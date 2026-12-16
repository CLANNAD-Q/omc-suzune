#!/bin/sh
# Exercise the real CPA native loader against a temporary, isolated config.
# Run on a Linux Docker host: sh test/smoke.sh path/to/omc-suzune-v0.1.10.so [CPA_IMAGE]
set -eu
so=$(realpath "$1")
image=${2:-eceasy/cli-proxy-api:v8.1.17}
d=$(mktemp -d)
name=suzune-smoke-$(basename "$d" | tr '[:upper:].' '[:lower:]-')
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || :; rm -rf "$d"; }
trap cleanup EXIT
mkdir -p "$d/plugins/linux/amd64" "$d/auth"
# CPA derives the plugin id from the file name (`<id>[-v<version>].so`) and only
# loads ids listed under plugins.configs. Copy as the plain id so a build named
# omc-suzune-smoke.so or omc-suzune-v0.1.10.so still registers as `omc-suzune`.
cp "$so" "$d/plugins/linux/amd64/omc-suzune.so"
# Synthetic credentials; the test container has no network.
printf '%s\n' '{"type":"workbuddy","site":"workbuddy","uid":"fixture","access":"synthetic-token-not-for-output"}' > "$d/auth/workbuddy-fixture.json"
printf '%s\n' 'host: 127.0.0.1' 'port: 8317' 'auth-dir: /stage/auth' 'remote-management:' '  secret-key: fixture-management-only' '  disable-control-panel: true' 'plugins:' '  enabled: true' '  dir: /stage/plugins' '  configs:' '    omc-suzune:' '      enabled: true' > "$d/config.yaml"
cat >> "$d/config.yaml" <<'EOF'
      自动读取积分: false
      自动读取今日用量: false
      用量刷新间隔: 15
      积分缓存时间: 0
      上游请求间隔: 2
      历史账本保留天数: 30
      调试日志: false
EOF
docker run -d --name "$name" --network none --memory 320m -e OMC_SUZUNE_STATE_PATH=/stage/plugins/omc-suzune-state.json -v "$d:/stage" -w /stage "$image" /CLIProxyAPI/CLIProxyAPI -config /stage/config.yaml >/dev/null
pid=$(docker inspect --format '{{.State.Pid}}' "$name")
get() { nsenter -t "$pid" -n curl -sS -m 4 "$@"; }
url=http://127.0.0.1:8317
for i in $(seq 1 15); do
  code=$(get -o /dev/null -w '%{http_code}' "$url/v0/resource/plugins/omc-suzune/ui" 2>/dev/null || :)
  [ "$code" != 200 ] || break
  sleep 1
done
if [ "$code" != 200 ]; then docker logs "$name"; exit 1; fi
base=$url/v0/management/plugins/omc-suzune
get -f "$url/v0/resource/plugins/omc-suzune/ui" | grep -q '铃音'
get -f "$url/v0/resource/plugins/omc-suzune/mark.svg" | grep -q '<svg'
workbuddy_icon=$(get -f "$url/v0/resource/plugins/omc-suzune/workbuddy.svg")
case "$workbuddy_icon" in '<svg'*) ;; *) exit 1 ;; esac
[ "$(get -o /dev/null -w '%{http_code}' "$base/accounts")" = 401 ]
[ "$(get -o /dev/null -w '%{http_code}' "$base/options")" = 401 ]
[ "$(get -o /dev/null -w '%{http_code}' "$url/v0/resource/plugins/omc-suzune/accounts")" = 404 ]
get -f -H 'Authorization: Bearer fixture-management-only' "$url/v0/management/plugins" | python3 -c '
import sys,json
plugin = next(p for p in json.load(sys.stdin)["plugins"] if p["id"]=="omc-suzune")
fields = plugin["config_fields"]
assert len(fields)==7 and all(f["description"] for f in fields), fields
assert {f["name"]:f["default"] for f in fields} == {"自动读取积分":True,"自动读取今日用量":True,"用量刷新间隔":5,"积分缓存时间":60,"上游请求间隔":1,"历史账本保留天数":180,"调试日志":False}, fields
print("PASS: CPA exposes seven plugin config fields")'
get -f -H 'Authorization: Bearer fixture-management-only' "$base/accounts" | python3 -c '
import sys, json
raw = sys.stdin.read()
assert "synthetic-token-not-for-output" not in raw
data = json.loads(raw)
assert data["options"] == {"auto_credits":False,"auto_today_usage":False,"usage_refresh_minutes":15,"credit_cache_seconds":0,"upstream_gap_seconds":2,"history_days":30}, data["options"]
rows = data["accounts"]
assert len(rows) == 1 and rows[0]["site"] == "workbuddy" and rows[0]["auth_index"], rows
print("PASS: native menu page, management authentication, credential callback and redaction")'
(
  auth='Authorization: Bearer fixture-management-only'
  get -f -H "$auth" "$base/options" | python3 -c 'import sys,json; x=json.load(sys.stdin); assert x["options"]["history_days"]==30 and not x["debug"] and not x["warning"],x'
  for endpoint in credits today-usage usage; do
    [ "$(get -o /dev/null -w '%{http_code}' -H "$auth" "$base/$endpoint?auto=1")" = 409 ]
  done
  get -f -H "$auth" "$base/settings" | python3 -c 'import sys,json; x=json.load(sys.stdin); assert not any(x["settings"][k] for k in ("auto_checkin","auto_checkin_intl","auto_tasks","auto_travel")); assert x["history"]==[]'
  [ "$(get -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"confirm":true}' "$base/export")" = 401 ]
  get -f -X POST -H "$auth" -H 'Content-Type: application/json' -d '{"data":[{"uid":"fixture","access_token":"not-rotated"},{"uid":"fresh","access_token":"synthetic-new-token","variant":"ai"}]}' "$base/import" | python3 -c 'import sys,json; x=json.load(sys.stdin); assert x=={"added":1,"disabled":1,"duplicate":1,"failed":0,"invalid":0},x'
  get -f -H "$auth" "$base/accounts" | python3 -c 'import sys,json; raw=sys.stdin.read(); x=json.loads(raw)["accounts"]; assert len(x)==2 and any(a["site"]=="workbuddy-ai" and a["disabled"] for a in x); assert "synthetic-new-token" not in raw'
  get -f -X POST -H "$auth" -H 'Content-Type: application/json' -d '{"confirm":true}' "$base/export" | python3 -c 'import sys,json; assert len(json.load(sys.stdin)["accounts"])==2'
  get -f -X POST -H "$auth" -H 'Content-Type: application/json' -d '{"auto_checkin":true,"checkin_at":"00:00","tasks_at":"09:10","travel_minutes":30}' "$base/settings" >/dev/null
  for i in $(seq 1 18); do
    if get -f -H "$auth" "$base/settings" | python3 -c 'import sys,json; h=json.load(sys.stdin)["history"]; sys.exit(not(len(h)==1 and h[0]["auto"] and h[0]["kind"]=="checkin" and h[0]["outcome"]=="failed"))'; then break; fi
    sleep 2
  done
  get -f -H "$auth" "$base/settings" | python3 -c 'import sys,json; h=json.load(sys.stdin)["history"]; assert len(h)==1 and h[0]["auto"] and h[0]["kind"]=="checkin" and h[0]["outcome"]=="failed"'
  python3 -c 'import sys,json; state=json.load(open(sys.argv[1])); assert len(state["checkin"]["attempted"]) == 1 and not state["checked"]' "$d/plugins/omc-suzune-state.json"
  [ "$(stat -c '%a' "$d/plugins/omc-suzune-state.json")" = 600 ]
  echo 'PASS: incremental import, protected export, and persistent background scheduling (offline synthetic credentials)'
)
