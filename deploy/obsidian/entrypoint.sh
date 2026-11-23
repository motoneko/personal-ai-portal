#!/bin/sh
set -eu
node /opt/obsidian/guard.cjs
exec ob sync --path /vault --continuous
