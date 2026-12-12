#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$(dirname "$(dirname "$0")")")" && pwd)"
suffix="$$"
service_user="rearcsvc${suffix}"
client_user="rearccli$suffix"
unauthorized_user="rearcunauth$suffix"
service_created=0
client_created=0
unauthorized_created=0
test_root="$(mktemp -d /tmp/re-archive-service-runtime-XXXXXX)"
archive_dir="$test_root/archive"
runtime_dir="$test_root/runtime"
socket_path="$runtime_dir/archive.sock"
service_uid=""
service_log="$(mktemp /tmp/re-archive-service-log-XXXXXX)"
owner_public_key_file="$test_root/owner-public.pem"
owner_private_key_file="$test_root/owner-private.pem"
owner_token_file="$test_root/client-state/owner-capability.json"
owner_public_key_b64=""
service_pid=""
# The service UID cannot traverse the runner's private home directory. Stage
# only the broker/test helpers under the world-traversable disposable /tmp root.
cp -a "$repo_root/tests/helpers" "$test_root/helpers"
mkdir "$test_root/native"
cp "$repo_root/tests/native/native_archive_service_fixture.cjs" "$test_root/native/"
cp "$repo_root/tests/native/native_archive_service_client_test.cjs" "$test_root/native/"
cp "$repo_root/tests/native/native_archive_service_owner_capability_test.cjs" "$test_root/native/"

cleanup() {
  local pid
  pid="$(sudo pgrep -u "$service_uid" -f '[n]ode .*nativeArchiveService.cjs' 2>/dev/null | head -n1 || true)"
  if [[ -n "$pid" ]]; then sudo kill -TERM "$pid" >/dev/null 2>&1 || true; fi
  if [[ "$service_created" == "1" ]]; then sudo userdel "$service_user" >/dev/null 2>&1 || true; fi
  if [[ "$unauthorized_created" == "1" ]]; then sudo userdel "$unauthorized_user" >/dev/null 2>&1 || true; fi
  if [[ "$client_created" == "1" ]]; then sudo userdel "$client_user" >/dev/null 2>&1 || true; fi
  sudo rm -rf -- "$test_root"
  rm -f -- "$service_log"
}
on_exit() {
  local status=$?
  if [[ "$status" != "0" ]]; then cat "$service_log" >&2 || true; fi
  cleanup
  exit "$status"
}
trap on_exit EXIT

if [[ "$(id -u)" == "0" ]] || ! sudo -n true 2>/dev/null; then
  echo "Run as an unprivileged CI user with passwordless sudo." >&2
  exit 2
fi
[[ -f /tmp/native_dirfd_capability.node && -f /tmp/native_archive_acceptor.node ]] || {
  echo "Native archive and peer credential addons must be compiled first." >&2; exit 2;
}

sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$service_user"
service_created=1
sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$client_user"
client_created=1
sudo usermod -a -G "$client_user" "$service_user"
sudo useradd --system --no-create-home --groups "$client_user" --shell /usr/sbin/nologin "$unauthorized_user"
unauthorized_created=1
service_uid="$(id -u "$service_user")"
client_uid="$(id -u "$client_user")"
client_gid="$(id -g "$client_user")"
node - "$owner_public_key_file" "$owner_private_key_file" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const [publicPath, privatePath] = process.argv.slice(2);
const pair = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(publicPath, pair.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644 });
fs.writeFileSync(privatePath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
NODE
sudo chown root:root "$owner_public_key_file"
sudo chmod 0644 "$owner_public_key_file"
sudo chown "$client_user:$client_user" "$owner_private_key_file"
sudo chmod 0600 "$owner_private_key_file"
owner_public_key_b64="$(base64 -w0 "$owner_public_key_file")"
[[ "$service_uid" != "$client_uid" && "$service_uid" != "$(id -u)" ]] || {
  echo "Service/client identity collision." >&2; exit 1;
}

sudo chown root:root "$test_root"
sudo chmod 0755 "$test_root"
sudo install -d -o "$client_user" -g "$client_user" -m 0700 "$test_root/client-state"
sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$archive_dir"
sudo install -d -o "$service_user" -g "$service_user" -m 0711 "$runtime_dir"

sudo -u "$service_user" -- env NATIVE_DIRFD_ADDON=/tmp/native_dirfd_capability.node \
  node "$test_root/native/native_archive_service_fixture.cjs" "$archive_dir"

start_service() {
  local crash_after_capability_durable="${1:-0}"
  sudo -u "$service_user" -- env \
    RE_ARCHIVE_DIRFD_ADDON=/tmp/native_dirfd_capability.node \
    RE_ARCHIVE_ACCEPTOR_ADDON=/tmp/native_archive_acceptor.node \
    RE_ARCHIVE_ROOT="$archive_dir" \
    RE_ARCHIVE_SOCKET="$socket_path" \
    RE_ARCHIVE_ALLOWED_UID="$client_uid" \
    RE_ARCHIVE_ALLOWED_GID="$client_gid" \
    RE_ARCHIVE_ID="recursive-earth-test-archive" \
    RE_ARCHIVE_OWNER_PUBLIC_KEY_B64="$owner_public_key_b64" \
    RE_ARCHIVE_TEST_CRASH_AFTER_CAPABILITY_DURABLE="$crash_after_capability_durable" \
    node "$test_root/helpers/nativeArchiveService.cjs" >>"$service_log" 2>&1 &
  service_pid="$!"
  for _ in $(seq 1 100); do
    if grep -q '"event":"archive_service_ready"' "$service_log" 2>/dev/null; then return 0; fi
    if [[ -S "$socket_path" ]] && grep -q 'archive_service_start_failed' "$service_log" 2>/dev/null; then
      cat "$service_log" >&2; return 1;
    fi
    sleep 0.05
  done
  cat "$service_log" >&2
  echo "Archive service did not become ready." >&2
  return 1
}

stop_service() {
  local pid
  pid="$(sudo pgrep -u "$service_uid" -f '[n]ode .*nativeArchiveService.cjs' 2>/dev/null | head -n1 || true)"
  [[ -n "$pid" ]] || { echo "Archive service process not found." >&2; return 1; }
  sudo kill -TERM "$pid"
  for _ in $(seq 1 100); do
    if ! sudo kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.05
  done
  sudo rm -f -- "$socket_path" # disposable runtime socket only; simulates RuntimeDirectory cleanup
  if [[ -n "$service_pid" ]]; then wait "$service_pid" || true; service_pid=""; fi
}

start_service 0
sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  node "$test_root/native/native_archive_service_client_test.cjs" authorized
sudo -u "$unauthorized_user" -- env RE_ARCHIVE_SOCKET="$socket_path" node "$test_root/native/native_archive_service_client_test.cjs" unauthorized
if sudo -u "$client_user" -- cat "$archive_dir/manifest.json" >/dev/null 2>&1; then
  echo "FAIL: IPC client UID can read service-private archive state." >&2; exit 1
fi

stop_service
: > "$service_log"
start_service 1
sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  RE_ARCHIVE_OWNER_PRIVATE_KEY_PATH="$owner_private_key_file" \
  RE_ARCHIVE_TEST_TOKEN_PATH="$owner_token_file" \
  node "$test_root/native/native_archive_service_owner_capability_test.cjs" crash-consume
set +e
wait "$service_pid"
crash_status=$?
set -e
service_pid=""
sudo rm -f -- "$socket_path" # disposable socket left by the intentionally crashed test service
if [[ "$crash_status" -ne 86 ]]; then
  echo "FAIL: injected post-fsync capability crash exited with $crash_status, expected 86." >&2
  cat "$service_log" >&2
  exit 1
fi

: > "$service_log"
start_service 0
sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  RE_ARCHIVE_OWNER_PRIVATE_KEY_PATH="$owner_private_key_file" \
  RE_ARCHIVE_TEST_TOKEN_PATH="$owner_token_file" \
  node "$test_root/native/native_archive_service_owner_capability_test.cjs" replay-after-restart
stop_service

echo "PASS: isolated archive broker UID, SO_PEERCRED allowlist, strict IPC, Owner capability signature/scope, durable one-use replay across crash/restart, and concurrent replay fencing."
