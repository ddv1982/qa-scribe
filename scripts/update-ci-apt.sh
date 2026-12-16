#!/usr/bin/env bash
set -euo pipefail

# A mirror can publish a new package index while we still have the previous
# signed Release file. Retry the whole refresh so APT validates a fresh pair.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
for attempt in 1 2 3; do
  if sudo env LC_ALL=C apt-get --error-on=any update 2>&1 | tee "$log"; then
    exit 0
  else
    status=$?
  fi
  if (( status != 100 || attempt == 3 )) || ! grep -Eq 'Mirror sync in progress|Hash Sum mismatch' "$log"; then
    exit "$status"
  fi
  delay=$((attempt * 10))
  echo "APT index mismatch. Refreshing package lists again in ${delay}s." >&2
  sleep "$delay"
done
