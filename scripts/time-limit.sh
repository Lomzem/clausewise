#!/usr/bin/env bash
set -u
limit=10
start=$EPOCHREALTIME
timeout "$limit" "$@"
status=$?
elapsed=$(awk -v s="$start" -v e="$EPOCHREALTIME" 'BEGIN { printf "%.2f", e - s }')
echo "elapsed ${elapsed}s (limit ${limit}s): $*"
if [ "$status" -eq 124 ]; then
  echo "::error::'$*' ran past the ${limit}s limit"
fi
exit "$status"
