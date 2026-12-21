#!/usr/bin/env bash
# Point-in-time recovery drill (T5.14), on Docker: proves a Tiles database can be brought back to
# the moment before a mistake from a backup and its archived WAL, and times it.
#
#   deploy/backup/pitr-drill.sh [--tool basebackup|pgbackrest] [--scale small|year] [--plant <folder>]
#
# (from the repository root; needs Docker and uv)
#
# --tool   basebackup: pg_basebackup and a WAL archive, PostgreSQL's own (the default).
#          pgbackrest: pgBackRest with the configuration, PostgreSQL settings and restore command of
#          docs/runbooks/backups.md, read from it, on a local repository instead of object storage.
# --scale  small: 8,000 readings, in seconds (the default; CI).
#          year: the die-casting sample plant's year (15.6 million readings, with its plant model,
#          events, documents and batch tables), ending now, compressed as Tiles' policy leaves it.
# --plant  the plant's folder with its generated/ files (`tiles-sample-plant generate die-casting
#          --all --out <folder>`); without it, `year` makes them first.
#
# 1. A TimescaleDB server archives its WAL; Tiles' migrations and the demo site are applied.
# 2. Readings are written and a full backup taken; then a week's more readings (with pgBackRest a
#    differential backup before the last day's): the good state, of which a digest is taken.
# 3. A mistake: every reading deleted. The server is then lost, volume and all.
# 4. A new server restores the backup and replays the archive to just before the mistake.
# 5. Checks: every reading is back, the same as it was (count and digest), so is every other table,
#    the mistake isn't there, the schema is at head and the API's role reads the site.
#    Timings are printed (and kept in $DRILL_REPORT, a Markdown table).
#
# The same steps, with your backup tool's commands, are the monthly drill in
# docs/runbooks/backups.md.
set -euo pipefail

TOOL=basebackup SCALE=small PLANT=
while [ $# -gt 0 ]; do
  case "$1 ${2:-}" in
    "--tool basebackup" | "--tool pgbackrest") TOOL=$2 ;;
    "--scale small" | "--scale year") SCALE=$2 ;;
    "--plant "?*) PLANT=$(cd "$2" && pwd) ;;
    *) sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "$0" >&2; exit 2 ;;
  esac
  shift 2
done

IMAGE=${TILES_DB_IMAGE:-timescale/timescaledb:2.30.2-pg17}
PGBACKREST=${DRILL_PGBACKREST:-2.57.0} # Alpine's package, of the image's own release
PORT=${DRILL_PORT:-55433}
REPORT=${DRILL_REPORT:-}
# Seconds to wait for a server to be ready (a restore replays its WAL first) or for WAL to be archived.
WAIT=${DRILL_WAIT:-$([ "$SCALE" = year ] && echo 7200 || echo 180)}
RUN=tiles-drill-$$
PASSWORD=drill-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
URL="postgresql://tiles:${PASSWORD}@127.0.0.1:${PORT}/tiles"
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
RUNBOOK=$ROOT/docs/runbooks/backups.md
WORK=$(mktemp -d)
SERVER_IMAGE=$IMAGE

say() { printf '\n== %s\n' "$*"; }
fail() { echo "$*" >&2; exit 1; }
cleanup() {
  docker rm -f "$RUN-primary" "$RUN-restored" >/dev/null 2>&1 || true
  docker volume rm "$RUN-data" "$RUN-archive" "$RUN-base" "$RUN-restore" >/dev/null 2>&1 || true
  [ "$SERVER_IMAGE" = "$IMAGE" ] || docker rmi "$SERVER_IMAGE" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

now_ms() { date +%s%3N; }
since() { awk -v ms="$(($(now_ms) - $1))" 'BEGIN { printf "%.1f", ms / 1000 }'; } # start: seconds since
psql_in() { # container, SQL: values, unaligned
  docker exec "$1" psql -X -q -v ON_ERROR_STOP=1 -U tiles -d tiles -Atc "$2"
}
wait_ready() { # container: accepting connections over TCP, out of recovery
  for _ in $(seq 1 "$WAIT"); do
    if docker exec "$1" pg_isready -q -h 127.0.0.1 -U tiles -d tiles 2>/dev/null \
      && [ "$(psql_in "$1" 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ]; then
      return 0
    fi
    [ "$(docker inspect -f '{{.State.Running}}' "$1")" = true ] || break
    sleep 1
  done
  docker logs "$1" 2>&1 | tail -40
  fail "$1 didn't become ready within ${WAIT}s"
}
wait_archived() { # the WAL so far is in the archive
  local last archived
  last=$(psql_in "$RUN-primary" 'SELECT pg_walfile_name(pg_switch_wal())')
  for _ in $(seq 1 "$WAIT"); do
    archived=$(psql_in "$RUN-primary" "SELECT coalesce(last_archived_wal >= '$last', false) FROM pg_stat_archiver")
    [ "$archived" = t ] && return 0
    sleep 1
  done
  psql_in "$RUN-primary" 'SELECT * FROM pg_stat_archiver' >&2
  fail "WAL $last wasn't archived within ${WAIT}s: archiving is failing"
}
tiles() { # a Tiles command against the drill's server; run from an empty directory, so no .env applies
  (cd "$WORK" && TILES_ENV=development TILES_DATABASE_URL="$URL" uv run --quiet --project "$ROOT/api" "$@")
}
state() { # container: what must come back: each table's rows, counted, and a digest of them
  psql_in "$1" "
    SELECT table_name, (xpath('/row/n/text()', query_to_xml(format(
      'SELECT concat(count(*), ''|'', coalesce(sum(hashtextextended(x::text, 0)::numeric), 0)) AS n FROM public.%I x',
      table_name), false, true, '')))[1]::text
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
}
lsn() { psql_in "$RUN-primary" 'SELECT pg_current_wal_insert_lsn()'; }

# What differs between the two tools: the server's settings, the backup and the restore.
VOLUMES=(-v "$RUN-archive:/archive" -v "$RUN-base:/backup")
if [ "$TOOL" = pgbackrest ]; then
  say "pgBackRest $PGBACKREST on $IMAGE"
  SERVER_IMAGE=$RUN-pgbackrest
  # The proxy, if this machine has one, only while building.
  docker build -q --network host --build-arg http_proxy --build-arg https_proxy -t "$SERVER_IMAGE" - <<DOCKER >/dev/null
FROM $IMAGE
RUN apk add --no-cache 'pgbackrest=~$PGBACKREST'
DOCKER
  # The runbook's configuration, its two repositories on local volumes instead of object storage.
  awk '/^# \/etc\/pgbackrest\/pgbackrest.conf/ { on = 1 } on && /^```/ { exit } on' "$RUNBOOK" \
    | sed -E -e '/^repo[12]-s3-/d' -e 's/^(repo[12]-type)=s3$/\1=posix/' \
      -e 's#^repo1-path=.*#repo1-path=/backup/repo#' -e 's#^repo2-path=.*#repo2-path=/archive/repo#' \
      -e "s/^(repo[12]-cipher-pass)=.*/\1=$PASSWORD/" >"$WORK/pgbackrest.conf"
  for line in '[tiles]' 'repo1-type=posix' 'repo2-type=posix' 'repo1-cipher-type=aes-256-cbc'; do
    grep -qxF "$line" "$WORK/pgbackrest.conf" || fail "The runbook's pgbackrest.conf has no $line"
  done
  echo 'pg1-user=tiles' >>"$WORK/pgbackrest.conf" # this server's superuser (the runbook's note)
  chmod 644 "$WORK/pgbackrest.conf"
  VOLUMES+=(-v "$WORK/pgbackrest.conf:/etc/pgbackrest/pgbackrest.conf:ro")
  SETTINGS=()
  while IFS= read -r line; do SETTINGS+=(-c "$(sed -E "s/ = /=/; s/='(.*)'\$/=\1/" <<<"$line")"); done \
    < <(awk '/^# postgresql.conf/ { on = 1; next } on && /^```/ { exit } on' "$RUNBOOK")
  [ "${#SETTINGS[@]}" = 8 ] || fail "The runbook's postgresql.conf isn't its four settings"
else
  SETTINGS=(-c wal_level=replica -c archive_mode=on -c archive_timeout=60
    -c 'archive_command=test ! -f /archive/%f && cp %p /archive/%f')
fi
pgbackrest() { docker exec -u postgres "$RUN-primary" pgbackrest --stanza=tiles --log-level-console=warn "$@"; }

if [ "$SCALE" = year ]; then
  if [ -z "$PLANT" ]; then
    say "The die-casting sample plant's year"
    PLANT=$WORK/plant
    tiles tiles-sample-plant generate die-casting --all --out "$PLANT"
  fi
  [ -d "$PLANT/generated/historian" ] || fail "$PLANT has no generated/historian"
  VOLUMES+=(-v "$PLANT:/plant:ro")
fi

say "A server that archives its WAL ($IMAGE)"
for v in data archive base restore; do docker volume create "$RUN-$v" >/dev/null; done
docker run --rm "${VOLUMES[@]}" "$IMAGE" chown postgres:postgres /archive /backup
docker run -d --name "$RUN-primary" -p "127.0.0.1:$PORT:5432" --shm-size=1g \
  -e POSTGRES_USER=tiles -e POSTGRES_PASSWORD="$PASSWORD" -e POSTGRES_DB=tiles \
  -v "$RUN-data:/var/lib/postgresql/data" "${VOLUMES[@]}" "$SERVER_IMAGE" postgres "${SETTINGS[@]}" >/dev/null
wait_ready "$RUN-primary"
if [ "$TOOL" = pgbackrest ]; then
  pgbackrest stanza-create
  pgbackrest check
fi

say "Tiles' schema and the demo site"
tiles tiles-migrate upgrade
tiles tiles-seed
SITE=$(psql_in "$RUN-primary" "SELECT s.id FROM sites s JOIN orgs o ON o.id = s.org_id WHERE o.slug = 'demo' LIMIT 1")

# The readings, in three parts: before the full backup, up to the last day, and the last day.
if [ "$SCALE" = year ]; then
  say "The plant's readings, staged"
  {
    echo "CREATE UNLOGGED TABLE public.drill_staged (at timestamptz, tag text, value float8, quality text);"
    for f in "$PLANT"/generated/historian/*/*.csv.gz "$PLANT"/generated/traces/*.csv.gz; do
      echo "\\copy drill_staged FROM PROGRAM 'zcat /plant/${f#"$PLANT"/}' CSV HEADER"
    done
  } | docker exec -i "$RUN-primary" psql -X -q -v ON_ERROR_STOP=1 -U tiles -d tiles
  staged=$(psql_in "$RUN-primary" 'SELECT count(*) FROM drill_staged')
  listed=$(python3 -c 'import json, sys
files = json.load(open(sys.argv[1]))["generated"]
print(sum(f["rows"] for p, f in files.items() if p.startswith(("historian/", "traces/"))))' "$PLANT/manifest.json")
  echo "$staged readings"
  [ "$staged" = "$listed" ] || fail "The plant's manifest lists $listed"
  # The year moved on to end now; a tag's reading sent twice is stored once, as Tiles does.
  SHIFT=$(psql_in "$RUN-primary" "
    INSERT INTO signals (site_id, tag) SELECT '$SITE', tag FROM drill_staged GROUP BY tag;
    SELECT extract(epoch FROM now() - max(at))::bigint FROM drill_staged")
  END=$(psql_in "$RUN-primary" 'SELECT now()')
  write() { # from, to (days before the end): those days' readings, then what the policy would compress by then
    # Without the per-row check that the signal exists (joined to it here): minutes saved, same rows.
    psql_in "$RUN-primary" "
      SET session_replication_role = replica;
      INSERT INTO samples (signal_id, at, value, quality)
      SELECT g.id, r.at + make_interval(secs => $SHIFT), r.value, lower(r.quality)
      FROM drill_staged r JOIN signals g ON g.tag = r.tag AND g.site_id = '$SITE'
      WHERE r.at + make_interval(secs => $SHIFT) > '$END'::timestamptz - make_interval(days => $1)
        AND r.at + make_interval(secs => $SHIFT) <= '$END'::timestamptz - make_interval(days => $2)
      ON CONFLICT DO NOTHING"
    psql_in "$RUN-primary" "
      SET client_min_messages = warning;
      SELECT compress_chunk(c, if_not_compressed => true)
      FROM show_chunks('samples', older_than => '$END'::timestamptz - make_interval(days => $2 + 7)) c" >/dev/null
  }
  PARTS=("400 7" "7 1" "1 0")
else
  write() { # tag, readings: one a second, ending now
    psql_in "$RUN-primary" "
      WITH s AS (INSERT INTO signals (site_id, tag) VALUES ('$SITE', '$1') RETURNING id)
      INSERT INTO samples (signal_id, at, value)
      SELECT s.id, now() - make_interval(secs => i), i FROM s, generate_series(1, $2) i"
  }
  PARTS=("drill.before-backup 5000" "drill.after-backup 2000" "drill.last 1000")
fi

say "Readings before the backup"
# shellcheck disable=SC2086 # a part is two arguments
write ${PARTS[0]}
if [ "$SCALE" = year ]; then
  say "The rest of the plant: its model, events, planned stops, documents and batch tables"
  TILES_LOG_LEVEL=WARNING tiles python "$ROOT/deploy/backup/drill_plant.py" "$PLANT" "$SITE" "$SHIFT"
fi
psql_in "$RUN-primary" 'VACUUM ANALYZE'
SIZE=$(psql_in "$RUN-primary" "SELECT pg_size_pretty(pg_database_size('tiles')
  - coalesce(pg_total_relation_size(to_regclass('public.drill_staged')), 0))")

say "Full backup of $SIZE"
FROM=$(lsn)
started=$(now_ms)
if [ "$TOOL" = pgbackrest ]; then
  # Without --start-fast it first waits minutes for the server's next checkpoint, spread out.
  pgbackrest backup --repo=1 --type=full --start-fast
else
  docker exec "$RUN-primary" pg_basebackup -U tiles -D /backup/base -X stream -c fast
fi
BACKUP_S=$(since "$started")
echo "took ${BACKUP_S}s"

say "More readings after the backup: the good state"
# shellcheck disable=SC2086
write ${PARTS[1]}
if [ "$TOOL" = pgbackrest ]; then
  FROM=$(lsn)
  started=$(now_ms)
  pgbackrest backup --repo=1 --type=diff --start-fast
  echo "differential backup took $(since "$started")s"
fi
# shellcheck disable=SC2086
write ${PARTS[2]}
[ "$SCALE" = small ] || psql_in "$RUN-primary" 'DROP TABLE drill_staged'
state "$RUN-primary" >"$WORK/good"
READINGS=$(awk -F'|' '$1 == "samples" { print $2 }' "$WORK/good")
echo "$READINGS readings"
if [ "$SCALE" = small ]; then [ "$READINGS" = 8000 ] || fail "8000 were written"; fi
WAL=$(psql_in "$RUN-primary" "SELECT pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_insert_lsn(), '$FROM'))")
GOOD=$(psql_in "$RUN-primary" 'SELECT now()')
echo "recover to $GOOD, $WAL of WAL after the backup"
sleep 2 # the mistake commits strictly later

say "The mistake, then the server is lost"
psql_in "$RUN-primary" "DELETE FROM samples"
[ "$(psql_in "$RUN-primary" 'SELECT count(*) FROM samples')" = 0 ] || fail "The mistake deleted nothing"
wait_archived # recovery has to see past the target, to the mistake
docker rm -f "$RUN-primary" >/dev/null
docker volume rm "$RUN-data" >/dev/null

if [ "$SCALE" = year ]; then
  # A new server has none of the backup in memory: empty this machine's file cache, to time its disk.
  docker run --rm --privileged "$IMAGE" sh -c 'sync && echo 3 >/proc/sys/vm/drop_caches'
fi

say "Restore into a new server, to $GOOD"
started=$(now_ms)
if [ "$TOOL" = pgbackrest ]; then
  DATA=/var/lib/postgresql/restore
  # The runbook's own command, for this target.
  RESTORE=$(awk '/pgbackrest --stanza=tiles --type=time/ { on = 1 } on { print } on && !/\\$/ { exit }' "$RUNBOOK" \
    | sed -E "s/--target=\"[^\"]*\"/--target=\"$GOOD\"/")
  grep -qF -- "--target=\"$GOOD\"" <<<"$RESTORE" || fail "The runbook's restore command wasn't found"
  # The new directory is the stanza's from now on, or the restored server can't archive its WAL.
  conf=$(sed "s#^pg1-path=.*#pg1-path=$DATA#" "$WORK/pgbackrest.conf")
  echo "$conf" >"$WORK/pgbackrest.conf"
  docker run --rm -v "$RUN-restore:$DATA" "${VOLUMES[@]}" "$SERVER_IMAGE" sh -euc "
    chown postgres:postgres $DATA && chmod 700 $DATA
    exec gosu postgres sh -euc '$RESTORE'"
else
  DATA=/var/lib/postgresql/data
  SETTINGS=() # not archiving: the restored settings below say so
  docker run --rm -v "$RUN-restore:$DATA" "${VOLUMES[@]}" "$IMAGE" sh -euc "
    cp -a /backup/base/. $DATA/
    chown -R postgres:postgres $DATA && chmod 700 $DATA
    touch $DATA/recovery.signal
    cat >> $DATA/postgresql.auto.conf <<CONF
restore_command = 'cp /archive/%f %p'
recovery_target_time = '$GOOD'
recovery_target_action = 'promote'
archive_mode = off
CONF"
fi
docker run --rm -v "$RUN-restore:$DATA" "$IMAGE" sync # on the disk, not only in memory
COPY_S=$(since "$started")
replay=$(now_ms)
docker run -d --name "$RUN-restored" -p "127.0.0.1:$PORT:5432" --shm-size=1g -e PGDATA="$DATA" \
  -v "$RUN-restore:$DATA" "${VOLUMES[@]}" "$SERVER_IMAGE" postgres "${SETTINGS[@]}" >/dev/null
wait_ready "$RUN-restored"
REPLAY_S=$(since "$replay")
RESTORE_S=$(since "$started")
echo "took ${RESTORE_S}s: ${COPY_S}s to restore the files, ${REPLAY_S}s to start and replay the WAL"

say "Checks"
state "$RUN-restored" >"$WORK/restored"
diff "$WORK/good" "$WORK/restored" || fail "The restored database isn't the good state (< good, > restored)"
echo "all $READINGS readings are back as they were, and so is every row of the other $(($(wc -l <"$WORK/good") - 1)) tables"
# Whole outputs first: `cmd | grep -q` can fail under pipefail when grep stops reading early.
log=$(docker logs "$RUN-restored" 2>&1)
grep -q 'recovery stopping before commit' <<<"$log" || fail "recovery didn't stop at the target"
if [ "$TOOL" = pgbackrest ]; then
  docker exec -u postgres "$RUN-restored" pgbackrest --stanza=tiles --log-level-console=warn check \
    || fail "The restored server doesn't archive its WAL: nothing after the restore would be backed up"
  echo "the restored server archives its WAL"
fi
revision=$(tiles tiles-migrate current | grep '^Rev:')
echo "$revision"
grep -q '(head)' <<<"$revision"
# As the API reads them: the role it switches to, scoped to the site, through site_samples (row
# security, migration 0024), so its grants, policies and the view came back too.
tiles python - "$SITE" "$READINGS" <<'PY'
import sys
import uuid

import psycopg
from psycopg.rows import dict_row

from tiles_api.settings import Settings
from tiles_api.store import act_as_app, scope_to_site

with psycopg.connect(Settings(_env_file=None).database_url.get_secret_value(), row_factory=dict_row) as conn:
    act_as_app(conn)
    scope_to_site(conn, uuid.UUID(sys.argv[1]))
    row = conn.execute("SELECT count(*) FROM site_samples").fetchone()
    assert row == {"count": int(sys.argv[2])}, row
    print(f"the API's role reads all {sys.argv[2]} readings of the site")
PY

say "Restored to $GOOD in ${RESTORE_S}s: every reading of the good state is back, the mistake isn't"
if [ -n "$REPORT" ]; then
  [ -s "$REPORT" ] || cat >"$REPORT" <<'HEAD'
| When (UTC) | Tool | Readings | Database | Full backup | WAL after the backup | Files restored | Start and WAL replay | Restore time | Checked |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
HEAD
  printf '| %s | %s | %s | %s | %ss | %s | %ss | %ss | **%ss** | every reading and table |\n' \
    "$(date -u +%Y-%m-%dT%H:%MZ)" "$TOOL" "$READINGS" "$SIZE" "$BACKUP_S" "$WAL" "$COPY_S" "$REPLAY_S" "$RESTORE_S" >>"$REPORT"
fi
