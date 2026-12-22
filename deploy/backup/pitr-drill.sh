#!/usr/bin/env bash
# Point-in-time recovery drill (T5.14), on Docker: proves a Tiles database can be brought back to
# the moment before a mistake from a backup and its archived WAL, and times it.
#
#   deploy/backup/pitr-drill.sh [--tool basebackup|pgbackrest] [--scale small|year] [--plant <folder>]
#
# (from the repository root; needs Docker and uv)
#
# --tool   basebackup: pg_basebackup and a WAL archive, PostgreSQL's own (the default).
#          pgbackrest: pgBackRest with the configuration, PostgreSQL settings and commands of
#          docs/runbooks/backups.md, read from it, on local repositories instead of object storage.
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
#    and the schema; the mistake isn't there, the schema is at head and the API's role reads the site.
#    Then the comparison itself: it must notice a reading or a document's vector
#    changed, an extension at another version, an index dropped, row security off.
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
# Alpine's package, from the image's own release: 2.57 and any patch of it, since Alpine keeps only
# the newest build of a package and an exact version would stop installing.
PGBACKREST=${DRILL_PGBACKREST:-2.57}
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
ANONYMOUS= # volumes Docker made for the image's own VOLUME

say() { printf '\n== %s\n' "$*"; }
fail() { echo "$*" >&2; exit 1; }
cleanup() { # also when stopped by a signal, in the middle of any step
  local status=$? volume left
  trap '' INT TERM HUP
  # What is still running would go on using the volumes, or make a container after the others are gone.
  pkill -TERM -P $$ 2>/dev/null || true
  for _ in $(seq 1 20); do
    docker rm -fv "$RUN-primary" "$RUN-restored" "$RUN-once" >/dev/null 2>&1 || true
    left=
    for volume in "$RUN-data" "$RUN-archive" "$RUN-base" "$RUN-restore"; do
      docker volume rm -f "$volume" >/dev/null 2>&1 || left=y
    done
    [ -n "$left" ] || break
    sleep 0.5 # a container being removed still holds its volumes
  done
  for volume in "$RUN-data" "$RUN-archive" "$RUN-base" "$RUN-restore" $ANONYMOUS; do
    if docker volume inspect "$volume" >/dev/null 2>&1; then
      echo "The drill left its volume $volume behind" >&2
      status=1
    fi
  done
  [ "$SERVER_IMAGE" = "$IMAGE" ] || docker rmi "$SERVER_IMAGE" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT
started_server() { # container: remembers its volumes, to check that they go with it
  ANONYMOUS+=" $(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}' "$1")"
}
once() { # docker run's arguments: one command, in a container named so that cleanup finds it
  docker run --rm --name "$RUN-once" "$@"
}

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
state() { # container: what must come back: the schema, the extensions, and each table's rows, counted, with a digest
  # pg_dump's \restrict lines hold a new random word each time.
  docker exec "$1" sh -euc 'pg_dump -U tiles -d tiles --schema-only --schema=public
    pg_dumpall -U tiles --globals-only --no-role-passwords' 2>"$WORK/dump.err" \
    | sed -E '/^\\(un)?restrict /d; /^--/d; /^$/d' || { cat "$WORK/dump.err" >&2; return 1; }
  psql_in "$1" "SELECT 'extension', extname, extversion FROM pg_extension ORDER BY 2"
  psql_in "$1" "
    SELECT 'rows', table_name, (xpath('/row/n/text()', query_to_xml(format(
      'SELECT concat(count(*), ''|'', coalesce(sum(hashtextextended(x::text, 0)::numeric), 0)) AS n FROM public.%I x',
      table_name), false, true, '')))[1]::text
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 2"
}
compare() { # the restored server against the good state: what differs is printed, and fails
  state "$RUN-restored" >"$WORK/restored" && diff "$WORK/good" "$WORK/restored"
}
page() { # the comment a block of the runbook starts with: the block, after it
  awk -v key="$1" '{ line = $0; sub(/^ +/, "", line) } on && line ~ /^```/ { exit }
    on { print line } index(line, key) == 1 { on = 1 }' "$RUNBOOK" | grep . || fail "The runbook has no block \"$1\""
}
step() { # the comment a step of the runbook starts with: its commands, up to the next comment
  page "$1" | sed '/^#/,$d' | grep . || fail "The runbook has no commands for \"$1\""
}
on_page() { # commands, what one of them must be
  grep -qE "$2" <<<"$1" || fail "The runbook's commands no longer include: $2"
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
  mkdir "$WORK/pgbackrest"
  CONF=$WORK/pgbackrest/pgbackrest.conf
  { page '# /etc/pgbackrest/pgbackrest.conf' && page "# The superuser, when it isn't postgres"; } \
    | sed -E -e '/^repo[12]-s3-/d' -e 's/^(repo[12]-type)=s3$/\1=posix/' \
      -e 's#^repo1-path=.*#repo1-path=/backup/repo#' -e 's#^repo2-path=.*#repo2-path=/archive/repo#' \
      -e "s/^(repo[12]-cipher-pass)=.*/\1=$PASSWORD/" >"$CONF"
  for line in '[tiles]' 'repo1-type=posix' 'repo2-type=posix' 'repo1-cipher-type=aes-256-cbc' \
    'repo2-cipher-type=aes-256-cbc'; do
    grep -qxF -- "$line" "$CONF" || fail "The runbook's pgbackrest.conf has no $line"
  done
  chmod 755 "$WORK/pgbackrest" && chmod 644 "$CONF"
  VOLUMES+=(-v "$WORK/pgbackrest:/etc/pgbackrest")
  # Every command the page gives, before any runs.
  SETUP=$(step '# Set up the repositories')
  WEEKLY=$(step '# Weekly: a full backup')
  DAILY=$(step '# Daily: a differential backup')
  MONTHLY=$(step '# Monthly: a full backup')
  RESTORE=$(step '# Restore to just before the mistake')
  NEW_PATH=$(step "# The new directory is the stanza's from now on")
  AFTER=$(step '# After the restore')
  for commands in "$SETUP" "$AFTER"; do on_page "$commands" ' check$'; done
  on_page "$SETUP" ' stanza-create$'
  on_page "$AFTER" ' backup$'
  # pgBackRest makes a repository's first backup a full one whatever is asked, so the page is what tells.
  for commands in "$WEEKLY" "$MONTHLY"; do on_page "$commands" ' --type=full backup$'; done
  SETTINGS=()
  while IFS= read -r line; do SETTINGS+=(-c "$(sed -E "s/ = /=/; s/='(.*)'\$/=\1/" <<<"$line")"); done \
    < <(page '# postgresql.conf')
  [ "${#SETTINGS[@]}" = 8 ] || fail "The runbook's postgresql.conf isn't its four settings"
else
  SETTINGS=(-c wal_level=replica -c archive_mode=on -c archive_timeout=60
    -c 'archive_command=test ! -f /archive/%f && cp %p /archive/%f')
fi
run_step() { # container, a step of the runbook: run as it is on the page, by the postgres user
  # Without start-fast a backup first waits minutes for the server's next checkpoint, spread out.
  docker exec -u postgres -e PGBACKREST_START_FAST=y -e PGBACKREST_LOG_LEVEL_CONSOLE=warn "$1" sh -euc "$2"
}
backed_up() { # container, repository, type: what the latest backup must be, in an encrypted repository
  local info cipher latest
  info=$(docker exec -u postgres "$1" pgbackrest --stanza=tiles --repo="$2" --output=json info \
    | python3 -c 'import json, sys; i = json.load(sys.stdin)[0]; b = i["backup"]; print(i["cipher"], len(b), b[-1]["type"] if b else "")')
  read -r cipher latest <<<"$info"
  [ "$cipher" = aes-256-cbc ] || fail "Repository $2 isn't encrypted as the page says (cipher: $cipher)"
  [ "${latest#* }" = "$3" ] || fail "The latest backup in repository $2 should be $3, not: $latest"
}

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
once "${VOLUMES[@]}" "$IMAGE" chown postgres:postgres /archive /backup
docker run -d --name "$RUN-primary" -p "127.0.0.1:$PORT:5432" --shm-size=1g \
  -e POSTGRES_USER=tiles -e POSTGRES_PASSWORD="$PASSWORD" -e POSTGRES_DB=tiles \
  -v "$RUN-data:/var/lib/postgresql/data" "${VOLUMES[@]}" "$SERVER_IMAGE" postgres "${SETTINGS[@]}" >/dev/null
started_server "$RUN-primary"
wait_ready "$RUN-primary"
if [ "$TOOL" = pgbackrest ]; then
  docker exec "$RUN-primary" pgbackrest version
  # The page's recovery point holds only if WAL is archived at least that often (0 is never).
  minutes=$(sed -nE 's/^\| Recovery point[^|]*\| ([0-9]+) minutes \|.*/\1/p' "$RUNBOOK")
  [ -n "$minutes" ] || fail "The runbook has no recovery point in minutes"
  timeout=$(psql_in "$RUN-primary" "SELECT setting FROM pg_settings WHERE name = 'archive_timeout'")
  if [ "$timeout" -eq 0 ] || [ "$timeout" -gt $((minutes * 60)) ]; then
    fail "The runbook promises to lose at most $minutes minutes, but its archive_timeout is $timeout seconds"
  fi
  run_step "$RUN-primary" "$SETUP"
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

embedded() { # number: a document whose one chunk has its vector (T4.08), made here: the drill needs no model
  psql_in "$RUN-primary" "
    WITH d AS (
      INSERT INTO documents (site_id, number, title, filename, content_type, pages, size, sha256, content, uploaded_by)
      VALUES ('$SITE', $1, 'Drill $1', 'drill.txt', 'text/plain', 1, 5, 'drill', 'drill', 'The drill') RETURNING id)
    INSERT INTO document_chunks (site_id, document_id, page, ordinal, language, text, embedding, embedding_model)
    SELECT '$SITE', d.id, 1, 0, 'english', 'drill',
      (SELECT array_agg(sin(i * $1)::real ORDER BY i) FROM generate_series(1, 384) i)::halfvec, 'drill' FROM d"
}

say "Readings before the backup"
# shellcheck disable=SC2086 # a part is two arguments
write ${PARTS[0]}
embedded 900001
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
  run_step "$RUN-primary" "$WEEKLY"
else
  docker exec "$RUN-primary" pg_basebackup -U tiles -D /backup/base -X stream -c fast
fi
BACKUP_S=$(since "$started")
echo "took ${BACKUP_S}s"
if [ "$TOOL" = pgbackrest ]; then
  backed_up "$RUN-primary" 1 full
  run_step "$RUN-primary" "$MONTHLY"
  backed_up "$RUN-primary" 2 full
fi

say "More readings after the backup: the good state"
# shellcheck disable=SC2086
write ${PARTS[1]}
if [ "$TOOL" = pgbackrest ]; then
  FROM=$(lsn)
  started=$(now_ms)
  run_step "$RUN-primary" "$DAILY"
  echo "differential backup took $(since "$started")s"
  backed_up "$RUN-primary" 1 diff
fi
# shellcheck disable=SC2086
write ${PARTS[2]}
embedded 900002
[ "$SCALE" = small ] || psql_in "$RUN-primary" 'DROP TABLE drill_staged'
state "$RUN-primary" >"$WORK/good"
READINGS=$(awk -F'|' '$1 == "rows" && $2 == "samples" { print $3 }' "$WORK/good")
echo "$READINGS readings"
grep -q '^extension|vector|' "$WORK/good" || fail "The database has no pgvector extension to restore"
vectors=$(psql_in "$RUN-primary" 'SELECT count(*) FROM document_chunks WHERE embedding IS NOT NULL')
[ "$vectors" -ge 2 ] || fail "No document's vectors to restore"
if [ "$SCALE" = small ]; then [ "$READINGS" = 8000 ] || fail "8000 were written"; fi
WAL=$(psql_in "$RUN-primary" "SELECT pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_insert_lsn(), '$FROM'))")
GOOD=$(psql_in "$RUN-primary" 'SELECT now()')
echo "recover to $GOOD, $WAL of WAL after the backup"
sleep 2 # the mistake commits strictly later

say "The mistake, then the server is lost"
psql_in "$RUN-primary" "DELETE FROM samples"
[ "$(psql_in "$RUN-primary" 'SELECT count(*) FROM samples')" = 0 ] || fail "The mistake deleted nothing"
wait_archived # recovery has to see past the target, to the mistake
docker rm -fv "$RUN-primary" >/dev/null
docker volume rm "$RUN-data" >/dev/null

if [ "$SCALE" = year ]; then
  # A new server has none of the backup in memory: empty this machine's file cache, to time its disk.
  once --privileged "$IMAGE" sh -c 'sync && echo 3 >/proc/sys/vm/drop_caches'
fi

say "Restore into a new server, to $GOOD"
started=$(now_ms)
if [ "$TOOL" = pgbackrest ]; then
  DATA=/var/lib/postgresql/restore
  # The runbook's own command, for this target.
  RESTORE=$(sed -E "s/--target=\"[^\"]*\"/--target=\"$GOOD\"/" <<<"$RESTORE")
  grep -qF -- "--target=\"$GOOD\"" <<<"$RESTORE" || fail "The runbook's restore command has no --target"
  once -v "$RUN-restore:$DATA" "${VOLUMES[@]}" "$SERVER_IMAGE" sh -euc "
    chown postgres:postgres $DATA && chmod 700 $DATA
    exec gosu postgres sh -euc '$RESTORE'"
  once "${VOLUMES[@]}" "$SERVER_IMAGE" sh -euc "$NEW_PATH"
else
  DATA=/var/lib/postgresql/data
  SETTINGS=() # not archiving: the restored settings below say so
  once -v "$RUN-restore:$DATA" "${VOLUMES[@]}" "$IMAGE" sh -euc "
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
once -v "$RUN-restore:$DATA" "$IMAGE" sync # on the disk, not only in memory
COPY_S=$(since "$started")
replay=$(now_ms)
docker run -d --name "$RUN-restored" -p "127.0.0.1:$PORT:5432" --shm-size=1g -e PGDATA="$DATA" \
  -v "$RUN-restore:$DATA" "${VOLUMES[@]}" "$SERVER_IMAGE" postgres "${SETTINGS[@]}" >/dev/null
started_server "$RUN-restored"
wait_ready "$RUN-restored"
REPLAY_S=$(since "$replay")
RESTORE_S=$(since "$started")
echo "took ${RESTORE_S}s: ${COPY_S}s to restore the files, ${REPLAY_S}s to start and replay the WAL"

say "Checks"
compare || fail "The restored database isn't the good state (< good, > restored)"
echo "all $READINGS readings are back as they were, and so is every row of the other $(($(grep -c '^rows|' "$WORK/good") - 1)) tables, $vectors document vectors among them; so are the schema and the extensions"
# Whole outputs first: `cmd | grep -q` can fail under pipefail when grep stops reading early.
log=$(docker logs "$RUN-restored" 2>&1)
grep -q 'recovery stopping before commit' <<<"$log" || fail "recovery didn't stop at the target"
if [ "$TOOL" = pgbackrest ]; then
  run_step "$RUN-restored" "$AFTER" \
    || fail "The restored server doesn't archive its WAL, or can't be backed up"
  backed_up "$RUN-restored" 1 full
  echo "the restored server archives its WAL and has a full backup"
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
from tiles_api.store import APP_ROLE, act_as_app, scope_to_site

with psycopg.connect(Settings(_env_file=None).database_url.get_secret_value(), row_factory=dict_row) as conn:
    act_as_app(conn)
    role = conn.execute("SELECT current_user::text AS role").fetchone()
    assert role == {"role": APP_ROLE}, role
    row = conn.execute("SELECT count(*) FROM site_samples").fetchone()
    assert row == {"count": 0}, f"with no site named, the API's role reads {row}"
    scope_to_site(conn, uuid.UUID(sys.argv[1]))
    row = conn.execute("SELECT count(*) FROM site_samples").fetchone()
    assert row == {"count": int(sys.argv[2])}, row
    print(f"the API's role reads all {sys.argv[2]} readings of the site, and none with no site named")
PY

say "The comparison itself: it notices a reading and a vector changed, an extension at another version, an index dropped and row security off"
# Named by its values, so that TimescaleDB decompresses no more than it must (it refuses a year's).
LATEST=$(psql_in "$RUN-restored" \
  "SELECT format('signal_id = %L AND at = %L', signal_id, at) FROM samples ORDER BY at DESC LIMIT 1")
psql_in "$RUN-restored" "
  UPDATE samples SET value = value + 1 WHERE $LATEST;
  UPDATE document_chunks SET embedding = (embedding::real[] || 1::real)[2:385]::halfvec WHERE id = (
    SELECT max(id) FROM document_chunks WHERE embedding_model = 'drill');
  UPDATE pg_extension SET extversion = '0' WHERE extname = 'vector';
  DROP INDEX warnings_site_time;
  ALTER TABLE warnings DISABLE ROW LEVEL SECURITY"
if compare >"$WORK/planted"; then fail "The comparison finds no difference where there are five"; fi
for planted in '^> rows\|samples\|' '^> rows\|document_chunks\|' '^> extension\|vector\|0$' \
  "^< CREATE .*INDEX warnings_site_time " '^< ALTER TABLE public.warnings ENABLE ROW LEVEL SECURITY'; do
  grep -qE "$planted" "$WORK/planted" || fail "The comparison misses a planted difference: $planted"
done
echo "all five noticed"

say "Restored to $GOOD in ${RESTORE_S}s: every reading of the good state is back, the mistake isn't"
if [ -n "$REPORT" ]; then
  [ -s "$REPORT" ] || cat >"$REPORT" <<'HEAD'
| When (UTC) | Tool | Readings | Database | Full backup | WAL after the backup | Files restored | Start and WAL replay | Restore time | Checked |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
HEAD
  printf '| %s | %s | %s | %s | %ss | %s | %ss | %ss | **%ss** | every reading and table |\n' \
    "$(date -u +%Y-%m-%dT%H:%MZ)" "$TOOL" "$READINGS" "$SIZE" "$BACKUP_S" "$WAL" "$COPY_S" "$REPLAY_S" "$RESTORE_S" >>"$REPORT"
fi
