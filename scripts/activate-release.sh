#!/usr/bin/env bash
# Run after the prebuilt image and a verified current-data backup are ready.
set -euo pipefail
release=${1:?Expected release SHA}
attempt=${2:?Expected run attempt}
[[ "$release" =~ ^[0-9a-f]{40}$ && "$attempt" =~ ^[0-9]+$ ]] || { echo 'Invalid release identity' >&2; exit 1; }
source_image="loongjump-release:$release"
compose=(docker compose)
if [ -f compose.inquiry-sync.yaml ] || [ -f secrets/best-tracking/credentials.json ] || [ -f secrets/employee-assistant/api_key ] || [ -f secrets/exchangerate/api_key ] || [ -f secrets/feishu/credentials.json ] || [ -f secrets/qianyi/credentials.json ]; then
  if [ -n "${COMPOSE_FILE:-}" ]; then
    IFS="${COMPOSE_PATH_SEPARATOR:-:}" read -r -a configured_files <<< "$COMPOSE_FILE"
    for file in "${configured_files[@]}"; do compose+=(-f "$file"); done
  else
    compose+=(-f compose.yaml)
    if [ -f compose.override.yaml ]; then compose+=(-f compose.override.yaml);
    elif [ -f compose.override.yml ]; then compose+=(-f compose.override.yml); fi
  fi
  if [ -f compose.inquiry-sync.yaml ]; then compose+=(-f compose.inquiry-sync.yaml); fi
  if [ -f secrets/employee-assistant/api_key ]; then compose+=(-f compose.employee-assistant.yaml); fi
  if [ -f secrets/best-tracking/credentials.json ]; then compose+=(-f compose.best-tracking.yaml); fi
  if [ -f secrets/exchangerate/api_key ]; then compose+=(-f compose.exchangerate.yaml); fi
  if [ -f secrets/feishu/credentials.json ]; then compose+=(-f compose.feishu.yaml); fi
  if [ -f secrets/qianyi/credentials.json ]; then compose+=(-f compose.qianyi.yaml); fi
fi
docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$source_image" | grep -Fxq "LOONGJUMP_RELEASE=$release"
app_image=$("${compose[@]}" config --images app)
[[ -n "$app_image" && "$app_image" != *$'\n'* && "$app_image" != *' '* && "$app_image" != *@* ]] || { echo 'Expected one mutable application image tag' >&2; exit 1; }
container=$("${compose[@]}" ps -q app)
[[ -n "$container" && "$container" != *$'\n'* ]] || { echo 'Expected one running application container' >&2; exit 1; }
previous_image=$(docker inspect --format '{{.Image}}' "$container")
docker tag "$previous_image" "loongjump-rollback:$release-$attempt"
docker tag "$source_image" "$app_image"
"${compose[@]}" up -d --no-build --pull never app
