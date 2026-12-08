#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

fail() {
  printf 'VRBridge: %s\n' "$*" >&2
  exit 1
}

mode="${1:---usb}"
case "$mode" in
  --usb|--desktop|--https) ;;
  *) fail 'Usage: ./start.sh [--usb | --desktop | --https]' ;;
esac
[[ "$#" -le 1 ]] || fail 'Usage: ./start.sh [--usb | --desktop | --https]'

export PORT="${PORT:-8080}"
[[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] && (( PORT <= 65535 )) ||
  fail 'PORT must be a whole number from 1 to 65535.'

node_bin=''
for candidate in "$(command -v node || true)" \
  /opt/homebrew/bin/node /usr/local/bin/node \
  '/Applications/ChatGPT.app/Contents/Resources/node'; do
  if [[ -n "$candidate" && -x "$candidate" ]] &&
    "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)' >/dev/null 2>&1; then
    node_bin="$candidate"
    break
  fi
done
[[ -n "$node_bin" ]] || fail 'Node.js 22 or newer is required. Install it with npm and try again.'

"$node_bin" --input-type=module -e 'await Promise.all([import("three"), import("ws")])' >/dev/null 2>&1 &&
  [[ -r node_modules/three/build/three.module.js && -r node_modules/three/build/three.core.js ]] ||
  fail 'Dependencies are missing or unusable. Run npm ci in the VRBridge repository.'

if [[ "$mode" == --https ]]; then
  export TLS_CERT="$PWD/certs/vrbridge.crt"
  export TLS_KEY="$PWD/certs/vrbridge.key"
  for file in "$TLS_CERT" "$TLS_KEY"; do
    [[ -f "$file" && -r "$file" && -s "$file" ]] ||
      fail "Missing or unreadable HTTPS file: $file. See the optional Wi-Fi setup in README.md."
  done
  export HOST=0.0.0.0
else
  unset TLS_CERT TLS_KEY
  export HOST=127.0.0.1
fi

if [[ "$mode" == --usb ]]; then
  if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    fail "Port $PORT is in use. Stop the other VR server and run this launcher again."
  fi

  adb_bin="$(command -v adb || true)"
  if [[ -z "$adb_bin" ]]; then
    adb_bin='/Applications/Meta Quest Developer Hub.app/Contents/Resources/bin/adb'
  fi
  [[ -x "$adb_bin" ]] ||
    fail 'Install Meta Quest Developer Hub or put Android Platform Tools on PATH.'

  printf 'Checking your Quest…\n'
  device_list="$("$adb_bin" devices)" || fail 'Could not list ADB devices.'
  serial=''
  while read -r device state rest; do
    [[ "$state" == device ]] || continue
    [[ -z "$serial" ]] || fail 'More than one ADB device is connected. Disconnect the others and try again.'
    serial="$device"
  done <<< "$device_list"

  if [[ -z "$serial" ]]; then
    printf '%s\n' "$device_list" >&2
    fail 'Connect and unlock your Quest, then accept its USB debugging prompt.'
  fi

  "$adb_bin" -s "$serial" reverse "tcp:$PORT" "tcp:$PORT" ||
    fail 'USB forwarding failed. Reconnect the Quest and try again.'
  printf 'Quest 3 browser: http://localhost:%s/\n' "$PORT"
  printf 'Keep the headset connected over USB.\n'
fi

exec "$node_bin" server/index.js
