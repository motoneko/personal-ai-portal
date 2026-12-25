#!/bin/sh
# Run in an isolated CI runner. Uses the actual production overlays and limits,
# without production environment files or touching portal/Obsidian services.
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
fixture=$(mktemp -d)
compose() {
  docker compose --project-directory "$fixture" -p qizhan-claude-compose-ci \
    -f "$repo/compose.yml" -f "$repo/compose.obsidian.yml" -f "$repo/compose.claude.yml" "$@"
}
if docker inspect qizhan-claude-runtime >/dev/null 2>&1; then
  echo 'Refusing to replace an existing Claude runtime'
  exit 1
fi
cleanup() { compose down --volumes >/dev/null; }
trap cleanup EXIT
: > "$fixture/.env"
: > "$fixture/.env.voice"
printf '%s\n' 'CLAUDE_GATEWAY_KEY=compose-ci-only-not-for-production-123456789' > "$fixture/.claude.env"
docker tag qizhan-claude-runtime:ci qizhan-claude-runtime:local
compose config --quiet
compose up -d --no-build --no-deps claude-runtime
for attempt in $(seq 1 30); do
  state=$(docker inspect --format '{{.State.Health.Status}}' qizhan-claude-runtime)
  if [ "$state" = healthy ]; then
    docker inspect qizhan-claude-runtime | python3 -c '
import json,sys
c=json.load(sys.stdin)[0]
assert c["HostConfig"]["Tmpfs"]=={"/tmp":"size=64m,nosuid"}
assert not c["HostConfig"]["PortBindings"]
assert c["HostConfig"]["Memory"]==384*1024*1024
assert c["Config"]["User"]=="10001:10001"
assert c["HostConfig"]["ReadonlyRootfs"]
assert any(m["Destination"] == "/opt/claude-cli" and not m["RW"] for m in c["Mounts"])
print("Actual compose overlays: healthy, private, non-root and correctly bounded")'
    compose run --rm --no-deps --entrypoint sh claude-updater -ec '
      test "$(id -u)" = 10001
      test -z "${CLAUDE_GATEWAY_KEY+x}"
      test ! -e /state/sessions.sqlite
      test -x /opt/claude-cli/claude
      flock -n /opt/claude-cli/.lock touch /opt/claude-cli/.probe
    '
    docker exec qizhan-claude-runtime sh -ec '
      test -f /opt/claude-cli/.probe
      test ! -w /opt/claude-cli
      claude --version
    '
    exit 0
  fi
  if [ "$state" = unhealthy ]; then exit 1; fi
  sleep 2
done
exit 1
