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
# The service UID cannot traverse the runner's private home directory. Stage
# only the broker/test helpers under the world-traversable disposable /tmp root.
cp -a "$repo_root/tests/helpers" "$test_root/helpers"
mkdir "$test_root/native"
cp "$repo_root/tests/native/native_archive_service_fixture.cjs" "$test_root/native/"
cp "$repo_root/tests/native/native_archive_service_client_test.cjs" "$test_root/native/"
cp "$repo_root/tests/native/native_archive_service_v2_client_test.cjs" "$test_root/native/"
cp "$repo_root/tests/native/native_archive_outcome_cross_process_test.cjs" "$test_root/native/"
client_dir="$test_root/client"
mkdir -m 0755 "$client_dir"
mkdir -m 0700 "$client_dir/secret"
openssl genpkey -algorithm ED25519 -out "$client_dir/secret/owner-private.pem" >/dev/null 2>&1
openssl pkey -in "$client_dir/secret/owner-private.pem" -pubout -out "$test_root/owner-public.pem" >/dev/null 2>&1
chmod 0400 "$client_dir/secret/owner-private.pem"
chmod 0644 "$test_root/owner-public.pem"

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

# Prove independent OS processes serialize outcome appends through the native
# archive writer marker, rather than relying on a per-process JS mutex.
NATIVE_DIRFD_ADDON=/tmp/native_dirfd_capability.node \
  node "$test_root/native/native_archive_outcome_cross_process_test.cjs"

sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$service_user"
service_created=1
sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$client_user"
client_created=1
sudo usermod -a -G "$client_user" "$service_user"
sudo chown -R "$client_user:$client_user" "$client_dir"
sudo useradd --system --no-create-home --groups "$client_user" --shell /usr/sbin/nologin "$unauthorized_user"
unauthorized_created=1
service_uid="$(id -u "$service_user")"
client_uid="$(id -u "$client_user")"
client_gid="$(id -g "$client_user")"
[[ "$service_uid" != "$client_uid" && "$service_uid" != "$(id -u)" ]] || {
  echo "Service/client identity collision." >&2; exit 1;
}

sudo chown root:root "$test_root"
sudo chmod 0755 "$test_root"
sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$archive_dir"
sudo install -d -o "$service_user" -g "$service_user" -m 0711 "$runtime_dir"

sudo -u "$service_user" -- env NATIVE_DIRFD_ADDON=/tmp/native_dirfd_capability.node \
  node "$test_root/native/native_archive_service_fixture.cjs" "$archive_dir"

start_service() {
  sudo -u "$service_user" -- env \
    RE_ARCHIVE_DIRFD_ADDON=/tmp/native_dirfd_capability.node \
    RE_ARCHIVE_ACCEPTOR_ADDON=/tmp/native_archive_acceptor.node \
    RE_ARCHIVE_ROOT="$archive_dir" \
    RE_ARCHIVE_SOCKET="$socket_path" \
    RE_ARCHIVE_ALLOWED_UID="$client_uid" \
    RE_ARCHIVE_ALLOWED_GID="$client_gid" \
    RE_ARCHIVE_OWNER_V2_ENABLED=1 \
    RE_ARCHIVE_OWNER_PUBLIC_KEY="$test_root/owner-public.pem" \
    RE_ARCHIVE_OWNER_KEY_ID=test-owner-v2 \
    RE_ARCHIVE_ID=test-archive-v2 \
    RE_ARCHIVE_OWNER_ISSUER=recursive-earth-test-owner \
    RE_ARCHIVE_OWNER_AUDIENCE=recursive-earth-archive-broker \
    RE_ARCHIVE_OWNER_SUBJECT=test-owner-subject \
    RE_ARCHIVE_FAULT_MARKER="$archive_dir/fault-consumed" \
    RE_ARCHIVE_FAULT_AUTHORIZATION_ID=f0f0f0f0-0000-4000-8000-000000000001 \
    RE_ARCHIVE_OUTCOME_FAULT_STAGE="${outcome_fault_stage:-}" \
    RE_ARCHIVE_OUTCOME_FAULT_MARKER="${outcome_fault_marker:-}" \
    node "$test_root/helpers/nativeArchiveService.cjs" >>"$service_log" 2>&1 &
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
}

start_service
sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  node "$test_root/native/native_archive_service_client_test.cjs" authorized
sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$client_dir/secret/owner-private.pem" \
  RE_ARCHIVE_REPLAY_FILE="$client_dir/replay.json" \
  node "$test_root/native/native_archive_service_v2_client_test.cjs" authorized
sudo -u "$unauthorized_user" -- env RE_ARCHIVE_SOCKET="$socket_path" node "$test_root/native/native_archive_service_client_test.cjs" unauthorized
if sudo -u "$client_user" -- cat "$archive_dir/manifest.json" >/dev/null 2>&1; then
  echo "FAIL: IPC client UID can read service-private archive state." >&2; exit 1
fi

sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$client_dir/secret/owner-private.pem" \
  RE_ARCHIVE_REPLAY_FILE="$client_dir/replay.json" \
  node "$test_root/native/native_archive_service_v2_client_test.cjs" fault
for _ in $(seq 1 100); do
  if ! sudo pgrep -u "$service_uid" -f "[n]ode .*nativeArchiveService.cjs" >/dev/null 2>&1; then break; fi
  sleep 0.05
done
sudo rm -f -- "$socket_path"
: > "$service_log"
start_service
sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
  RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$client_dir/secret/owner-private.pem" \
  RE_ARCHIVE_REPLAY_FILE="$client_dir/replay.json" \
  node "$test_root/native/native_archive_service_v2_client_test.cjs" replay
stop_service

# Exercise every outcome publication boundary against the real native
# descriptor-backed directory adapter. Pre-publication crashes must leave a
# staging marker that blocks readiness; post-publication crashes must recover
# only the fully validated terminal record.
for outcome_fault_stage in outcome_stage_created outcome_record_written outcome_file_synced outcome_published outcome_directory_synced; do
  archive_dir="$test_root/archive-$outcome_fault_stage"
  replay_file="$client_dir/replay-$outcome_fault_stage.json"
  outcome_fault_marker="$archive_dir/outcome-fault-marker"
  sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$archive_dir"
  sudo -u "$service_user" -- env NATIVE_DIRFD_ADDON=/tmp/native_dirfd_capability.node \
    node "$test_root/native/native_archive_service_fixture.cjs" "$archive_dir"
  : > "$service_log"
  start_service
  sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
    RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$client_dir/secret/owner-private.pem" \
    RE_ARCHIVE_REPLAY_FILE="$replay_file" \
    node "$test_root/native/native_archive_service_v2_client_test.cjs" outcome-fault
  for _ in $(seq 1 100); do
    if ! sudo pgrep -u "$service_uid" -f "[n]ode .*nativeArchiveService.cjs" >/dev/null 2>&1; then break; fi
    sleep 0.05
  done
  sudo test -f "$outcome_fault_marker"
  sudo rm -f -- "$socket_path"
  : > "$service_log"
  if [[ "$outcome_fault_stage" == outcome_stage_created || "$outcome_fault_stage" == outcome_record_written || "$outcome_fault_stage" == outcome_file_synced ]]; then
    if start_service; then
      echo "FAIL: broker became ready with incomplete outcome staging at $outcome_fault_stage." >&2
      exit 1
    fi
    grep -q 'archive_service_start_failed: outcome_journal_incomplete_staging' "$service_log"
  else
    start_service
    sudo -u "$client_user" -- env RE_ARCHIVE_SOCKET="$socket_path" \
      RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$client_dir/secret/owner-private.pem" \
      RE_ARCHIVE_REPLAY_FILE="$replay_file" RE_ARCHIVE_EXPECTED_STATUS=verified \
      node "$test_root/native/native_archive_service_v2_client_test.cjs" replay
    stop_service
  fi
done

echo "PASS: native descriptor-backed outcome publication crash matrix, authenticated status recovery, peer credential isolation, and broker restart."
