#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Native descriptor addon production build requires Linux." >&2
  exit 1
fi

CC_BIN="${CC:-cc}"
NODE_INCLUDE_DIR="${NODE_INCLUDE_DIR:-/usr/include/node}"
OUTPUT_DIR="${NATIVE_ADDON_OUTPUT_DIR:-build/native}"
OUTPUT_FILE="$OUTPUT_DIR/native_dirfd_capability.node"

command -v "$CC_BIN" >/dev/null 2>&1 || {
  echo "C compiler not found: $CC_BIN" >&2
  exit 1
}
test -f "$NODE_INCLUDE_DIR/node_api.h" || {
  echo "Node-API headers not found under $NODE_INCLUDE_DIR (install libnode-dev or set NODE_INCLUDE_DIR)." >&2
  exit 1
}

if [[ "${NATIVE_ADDON_TESTING:-0}" == "1" ]]; then
  TEST_FLAGS=(-DRE_TESTING)
else
  TEST_FLAGS=()
fi

mkdir -p "$OUTPUT_DIR"
tmp_file="$(mktemp "$OUTPUT_DIR/.native_dirfd_capability.XXXXXX")"
cleanup() { rm -f "$tmp_file"; }
trap cleanup EXIT

"$CC_BIN" -shared -fPIC -DNAPI_VERSION=8 -DNODE_GYP_MODULE_NAME=native_dirfd_capability "${TEST_FLAGS[@]}" \
  -std=c11 -Wall -Wextra -Werror -O2 -pthread \
  -I"$NODE_INCLUDE_DIR" -Itests/native \
  tests/native/native_dirfd_capability.c \
  tests/native/native_dirfd_capability_napi.c \
  -o "$tmp_file"

chmod 0755 "$tmp_file"
mv -f "$tmp_file" "$OUTPUT_FILE"
trap - EXIT
echo "Built production Node-API addon: $OUTPUT_FILE"
