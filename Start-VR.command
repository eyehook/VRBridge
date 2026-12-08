#!/usr/bin/env bash
# Double-click in Finder or run from Terminal.
launcher="$(dirname -- "${BASH_SOURCE[0]}")/start.sh"
"$launcher" "$@"
status=$?
if [[ "$status" -ne 0 && -t 0 ]]; then
  read -r -p 'Press Return to close… ' unused
fi
exit "$status"
