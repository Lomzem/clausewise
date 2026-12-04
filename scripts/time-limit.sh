#!/usr/bin/env bash
set -u
limit=10
warn_after=7.5
log=$(mktemp)
trap 'rm -f "$log"' EXIT
start=$EPOCHREALTIME
timeout "$limit" "$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
elapsed=$(awk -v s="$start" -v e="$EPOCHREALTIME" 'BEGIN { printf "%.2f", e - s }')
steps=$(sed -n 's/^\([^ |]*\) *| Done in \(.*\)$/\1 \2/p' "$log" | paste -sd ',' - | sed 's/,/, /g')
echo "elapsed ${elapsed}s (limit ${limit}s): $*"
if [ "$status" -eq 124 ]; then
  echo "::error::'$*' ran past the ${limit}s limit. Steps done: ${steps:-none}"
elif awk -v e="$elapsed" -v w="$warn_after" 'BEGIN { exit !(e > w) }'; then
  echo "::warning::'$*' took ${elapsed}s of its ${limit}s limit (${steps}). Move work to the comprehensive lane or make a step cheaper."
fi
exit "$status"
