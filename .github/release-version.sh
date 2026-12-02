#!/usr/bin/env bash
# release-version.sh <yymmdd> < tags: the next release, v0.YYMMDD.N (same scheme as node-ctl), from the
# existing tag names on stdin. N is one past that day's highest, 1 for the first.
set -euo pipefail

day=${1:-}
case $day in
  [0-9][0-9][0-9][0-9][0-9][0-9]) ;;
  *) echo "usage: release-version.sh <yymmdd> < tags" >&2; exit 2 ;;
esac

# max + 1, not count + 1: a deleted tag in between must not hand out a number that is still taken.
max=0
while IFS= read -r tag || [ -n "$tag" ]; do
  n=${tag#"v0.$day."}
  case $n in
    "$tag" | '' | *[!0-9]*) continue ;; # another day's tag, a pre-release or not ours
  esac
  if [ "$((10#$n))" -gt "$max" ]; then max=$((10#$n)); fi
done
echo "v0.$day.$((max + 1))"
