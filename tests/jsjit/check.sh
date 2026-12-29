#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$(dirname "$0")"
clang -O2 -Wall -Werror kernel.c -o "$d/native"
"$d/native"
clang -O2 -DBB_NO_JIT kernel.c -o "$d/off"
"$d/off"
