#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
api=stream-langgraph-api-1
postgres=stream-langgraph-postgres-1
redis=stream-langgraph-redis-1
network=stream_default

if ! docker container inspect "$postgres" "$redis" >/dev/null; then
  .venv/bin/langgraph up --wait --docker-compose compose.local.yml
  exit 0
fi

wait_healthy() {
  local container=$1 status deadline=$((SECONDS + 120))
  while (( SECONDS < deadline )); do
    status=$(docker inspect --format '{{.State.Status}}{{if .State.Health}}:{{.State.Health.Status}}{{end}}' "$container")
    case "$status" in
      running:healthy) return 0 ;;
      exited:*|exited|dead:*) break ;;
    esac
    sleep 1
  done
  echo "$container did not become healthy. Check docker logs $container." >&2
  return 1
}

recreate_api() {
  if docker container inspect "$api" >/dev/null 2>&1; then
    docker rm -f "$api" >/dev/null
  fi
  .venv/bin/langgraph up --no-pull --image stream-langgraph-api --wait --docker-compose compose.local.yml
}

on_network() {
  local attached
  attached=$(docker inspect --format "{{if index .NetworkSettings.Networks \"$network\"}}yes{{end}}" "$api")
  [[ "$attached" == yes ]]
}

docker start "$postgres" "$redis" >/dev/null
wait_healthy "$postgres"
wait_healthy "$redis"

if ! docker container inspect "$api" >/dev/null 2>&1; then
  recreate_api
elif ! on_network && ! docker network connect --alias langgraph-api "$network" "$api"; then
  recreate_api
elif ! docker start "$api" >/dev/null || ! wait_healthy "$api"; then
  if ! on_network; then
    recreate_api
  else
    exit 1
  fi
fi

curl --fail --silent --show-error --max-time 10 http://127.0.0.1:8123/ok
printf '\n'
