#!/usr/bin/env bash
# Stops the restore drill (pitr-drill.sh) in the middle of its pgBackRest restore, as a cancelled CI
# job or Ctrl-C would, and checks that it ends as failed and leaves no container, volume or image.
#
#   deploy/backup/pitr-drill-stop.sh [drill script]
#
# (from the repository root; needs Docker and uv)
set -euo pipefail

DRILL=${1:-$(dirname "$0")/pitr-drill.sh}
LOG=$(mktemp)
"$DRILL" --tool pgbackrest >"$LOG" 2>&1 &
PID=$! # which the drill's names carry
RUN=tiles-drill-$PID
trap 'rm -f "$LOG"' EXIT

restoring() { docker ps -q --filter "volume=$RUN-restore"; }
until [ -n "$(restoring)" ]; do
  kill -0 "$PID" 2>/dev/null || { cat "$LOG"; echo "The drill ended before its restore" >&2; exit 1; }
  sleep 0.05
done
# Held where it is, as a big restore would go on: it can't finish, and so go away, by itself.
# shellcheck disable=SC2046 # one ID each
docker pause $(restoring) >/dev/null
kill -TERM "$PID"
status=0
wait "$PID" || status=$?
tail -n 3 "$LOG"
grep -q '^== Restore into' "$LOG" || { echo "It was stopped before its restore" >&2; exit 1; }
if grep -q '^== Checks' "$LOG"; then echo "It was stopped after its restore" >&2; exit 1; fi

sleep 2 # anything still starting would show by now
left=$({
  docker ps -a --filter "name=$RUN" --format 'container {{.Names}}'
  for v in data archive base restore; do
    docker ps -a --filter "volume=$RUN-$v" --format 'container {{.Names}}'
  done
  docker volume ls --filter "name=$RUN" --format 'volume {{.Name}}'
  docker images --filter "reference=$RUN*" --format 'image {{.Repository}}'
} | sort -u)
if [ -n "$left" ]; then printf 'The stopped drill left:\n%s\n' "$left" >&2; exit 1; fi
[ "$status" != 0 ] || { echo "The stopped drill ended as if it had passed" >&2; exit 1; }
echo "Stopped during the restore (exit $status), and nothing of it is left"
