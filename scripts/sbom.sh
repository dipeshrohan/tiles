#!/usr/bin/env bash
# The software bills of materials (CycloneDX; T5.08) of the source tree and the three images, written
# to a folder and checked (scripts/check-sbom.js). CI runs it on every pull request, the Release
# workflow on the images it has published. Needs Docker and Node.
#   scripts/sbom.sh <folder> <api image> <edge image> <web image>
# An image is one in the local Docker, or else is read from its registry.
set -euo pipefail

# Pinned by digest too: a tag can be moved. Not 0.58 or older: they can't read uv.lock.
TRIVY=mirror.gcr.io/aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb

[ $# = 4 ] || { echo "Usage: $0 <folder> <api image> <edge image> <web image>" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$1"
out=$(cd "$1" && pwd)
# Never check an earlier run's.
rm -f "$out"/tiles-{source,api-image,edge-image,web-image}.cdx.json

sbom() { # <name> <trivy arguments>
  local name=$1
  shift
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$root:/src:ro" -v "$out:/out" "$TRIVY" \
    "$@" --format cyclonedx --output "/out/$name.cdx.json" --quiet --skip-version-check --disable-telemetry
}

# The app has no runtime dependencies, so all of npm's are development ones, left out by default.
sbom tiles-source fs --include-dev-deps /src
sbom tiles-api-image image "$2"
sbom tiles-edge-image image "$3"
sbom tiles-web-image image "$4"
node "$root/scripts/check-sbom.js" "$out"
