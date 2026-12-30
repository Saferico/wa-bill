#!/usr/bin/env bash
# Feeds the real output of wa-bill to the recorder one line at a time, so the
# GIF can be read. The text is unmodified: it is the same bytes the command
# prints, only paced. Used by docs/PUBLISHING.md.
set -eu
printf '$ node bin/wa-bill.js examples/october-usage.csv --no-advice\n'
sleep 0.6
node bin/wa-bill.js examples/october-usage.csv --no-advice | while IFS= read -r line; do
  printf '%s\n' "$line"
  sleep 0.022
done
sleep 1.8
