#!/usr/bin/env bash
# Publishes the checked-out version (spec 023).
#   scripts/deploy.sh            build, try it beside the live one, switch, go back if it fails
#   scripts/deploy.sh rollback   start the version before the live one again
# Container logs are never printed: the repo's workflow logs are public.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=${NAME:-moto-backend}
LIVE_PORT=${LIVE_PORT:-3001}
SPARE_PORT=${SPARE_PORT:-3002}
APP_PORT=${APP_PORT:-4201}
NETWORK=${NETWORK:-my-network}
ENV_FILE=${ENV_FILE:-.env}
WAIT_SECONDS=${WAIT_SECONDS:-60}

TRIAL=$NAME-trial
PREVIOUS=$NAME-previous
FAILED=$NAME-failed

exists() { docker container inspect "$1" >/dev/null 2>&1; }
remove() { if exists "$1"; then docker rm -f "$1" >/dev/null; fi; }

start() { # name, image, port, restart policy
  docker run -d --name "$1" --restart "$4" --network "$NETWORK" \
    -p "127.0.0.1:$3:$APP_PORT" --env-file "$ENV_FILE" "$2" >/dev/null
}

# Healthy means five good answers in a row. The app only answers once its database is connected.
healthy() { # port
  local good=0 end=$((SECONDS + WAIT_SECONDS))
  while [ "$SECONDS" -lt "$end" ]; do
    if curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$1/api/wakeup" 2>/dev/null; then
      good=$((good + 1))
      if [ "$good" -ge 5 ]; then return 0; fi
    else
      good=0
    fi
    sleep 1
  done
  return 1
}

# Puts the version before the live one back. The live one is kept, stopped, as "-failed".
go_back() {
  exists "$PREVIOUS" || { echo "There is no earlier version to go back to."; return 1; }
  remove "$FAILED"
  if exists "$NAME"; then
    docker update --restart no "$NAME" >/dev/null
    docker stop "$NAME" >/dev/null
    docker rename "$NAME" "$FAILED"
  fi
  docker rename "$PREVIOUS" "$NAME"
  docker update --restart always "$NAME" >/dev/null
  docker start "$NAME" >/dev/null
  if healthy "$LIVE_PORT"; then
    echo "The earlier version is live again."
  else
    echo "The earlier version was started but doesn't answer. Look at: docker logs $NAME"
    return 1
  fi
}

if [ "${1:-}" = rollback ]; then
  go_back
  exit
fi

echo "Building the new version"
docker build -q -t "$NAME:trial" . >/dev/null

echo "Trying it on port $SPARE_PORT, beside the live version"
remove "$TRIAL"
if ! start "$TRIAL" "$NAME:trial" "$SPARE_PORT" no || ! healthy "$SPARE_PORT"; then
  if exists "$TRIAL"; then docker stop "$TRIAL" >/dev/null || true; fi
  echo "NOT PUBLISHED: the new version doesn't start. The live version was not touched."
  echo "On the server, see: docker logs $TRIAL"
  exit 1
fi
remove "$TRIAL"

echo "Switching"
if exists "$NAME"; then
  remove "$PREVIOUS"
  # Otherwise both would start after a server restart.
  docker update --restart no "$NAME" >/dev/null
  docker stop "$NAME" >/dev/null
  docker rename "$NAME" "$PREVIOUS"
fi
if ! start "$NAME" "$NAME:trial" "$LIVE_PORT" always || ! healthy "$LIVE_PORT"; then
  echo "NOT PUBLISHED: the new version stopped answering after the switch. Going back."
  go_back || true
  exit 1
fi
docker tag "$NAME:trial" "$NAME:latest"
remove "$FAILED"
echo "Published. To go back: scripts/deploy.sh rollback"
