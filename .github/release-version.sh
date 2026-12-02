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
# The anchors drop another day's tags and pre-releases.
max=$(sed -n "s/^v0\.$day\.\([0-9][0-9]*\)\$/\1/p" | sort -n | tail -n 1)
echo "v0.$day.$((10#${max:-0} + 1))"
