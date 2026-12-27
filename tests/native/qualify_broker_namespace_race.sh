#!/usr/bin/env bash
set -euo pipefail
set -x

repo_root="$(cd "$(dirname "$(dirname "$(dirname "$0")")")" && pwd)"
suffix="$$"
service_user="rearcsvc-race$suffix"
app_user="rearcapp-race$suffix"
service_created=0
app_created=0
broker_pid=""
test_root="$(mktemp -d /tmp/re-native-broker-race-XXXXXX)"
archive_dir="$test_root/archive"
attacker_dir="$test_root/attacker"
ready_fifo="$test_root/ready.fifo"
release_fifo="$test_root/release.fifo"
helper="/tmp/native_dirfd_broker_namespace_race_test"
log="/tmp/native_dirfd_broker_race_${suffix}.log"

cleanup() {
  if [[ -n "$broker_pid" ]]; then
    kill "$broker_pid" >/dev/null 2>&1 || true
    wait "$broker_pid" >/dev/null 2>&1 || true
  fi
  if [[ "$service_created" == "1" ]]; then sudo userdel "$service_user" >/dev/null 2>&1 || true; fi
  if [[ "$app_created" == "1" ]]; then sudo userdel "$app_user" >/dev/null 2>&1 || true; fi
  sudo rm -rf -- "$test_root" "$helper"
  rm -f -- "$log"
}
trap cleanup EXIT

if [[ "$(id -u)" == "0" ]]; then
  echo "Run as an unprivileged CI user with passwordless sudo." >&2
  exit 2
fi
if ! sudo -n true 2>/dev/null; then
  echo "Passwordless sudo is required to create isolated test UIDs." >&2
  exit 2
fi

sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$service_user"
service_created=1
sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$app_user"
app_created=1
[[ "$(id -u "$service_user")" != "$(id -u "$app_user")" ]] || {
  echo "FAIL: broker and adversary unexpectedly share a UID." >&2; exit 1;
}

cc -std=c11 -Wall -Wextra -Werror -O2 -pthread \
  -I"$repo_root/tests/native" \
  "$repo_root/tests/native/native_dirfd_capability.c" \
  "$repo_root/tests/native/native_dirfd_broker_namespace_race_test.c" \
  -o "$helper"

mkfifo "$ready_fifo" "$release_fifo"
chmod 0666 "$ready_fifo" "$release_fifo"
sudo chown root:root "$test_root"
sudo chmod 0755 "$test_root"
sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$archive_dir"
sudo install -d -o "$app_user" -g "$app_user" -m 0700 "$attacker_dir"

sudo -u "$service_user" -- "$helper" "$archive_dir" seed
printf '%s' "foreign-replacement-must-not-enter" | sudo -u "$app_user" -- tee "$attacker_dir/replacement.dat" >/dev/null

# Broker pins the predecessor, verifies the directory entry, and blocks at a
# FIFO barrier immediately before the pinned rename. No sleeps or probabilistic
# race scheduling are used.
sudo -u "$service_user" -- "$helper" "$archive_dir" race "$ready_fifo" "$release_fifo" >"$log" 2>&1 &
broker_pid=$!

ready_token="$(timeout 30 cat "$ready_fifo")"
[[ "$ready_token" == "checked" ]] || { echo "FAIL: broker did not reach the pre-rename barrier." >&2; cat "$log" >&2; exit 1; }

# The attacker is a distinct OS UID and owns its source file. It attempts a
# same-name replacement precisely while the broker holds the participant lock.
if sudo -u "$app_user" -- mv "$attacker_dir/replacement.dat" "$archive_dir/candidate.dat" 2>/dev/null; then
  echo "FAIL: distinct-UID adversary replaced the broker-owned target." >&2
  exit 1
fi
sudo -u "$app_user" -- test -f "$attacker_dir/replacement.dat" || {
  echo "FAIL: attacker source unexpectedly disappeared." >&2; exit 1;
}
[[ "$(sudo cat "$archive_dir/candidate.dat")" == "broker-owned-original-inode" ]] || {
  echo "FAIL: protected predecessor changed while broker was paused." >&2; exit 1;
}

timeout 30 bash -c 'printf "release\n" > "$1"' _ "$release_fifo"
if ! wait "$broker_pid"; then cat "$log" >&2; exit 1; fi
broker_pid=""
grep -q "PASS: distinct-UID writer was excluded" "$log" || { cat "$log" >&2; exit 1; }
sudo -u "$service_user" -- test ! -e "$archive_dir/candidate.dat"
[[ "$(sudo cat "$archive_dir/.re-tombstone-broker-race")" == "broker-owned-original-inode" ]]
[[ "$(sudo cat "$attacker_dir/replacement.dat")" == "foreign-replacement-must-not-enter" ]]

echo "PASS: deterministic two-process pre-rename barrier; distinct-UID namespace write denied; original predecessor moved intact to retained tombstone."
