#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$(dirname "$(dirname "$0")")")" && pwd)"
suffix="$$"
service_user="rearcsvc$suffix"
app_plugin_user="rearcapp$suffix"
service_uid_created=0
app_uid_created=0
test_root="$(mktemp -d /tmp/re-native-service-boundary-XXXXXX)"
archive_dir="$test_root/archive"
restore_dir="$test_root/archive-restore"
collision_dir="$test_root/archive-collision"
helper="/tmp/native_dirfd_service_uid_boundary_test"

cleanup() {
  if [[ "$service_uid_created" == "1" ]]; then sudo userdel "$service_user" >/dev/null 2>&1 || true; fi
  if [[ "$app_uid_created" == "1" ]]; then sudo userdel "$app_plugin_user" >/dev/null 2>&1 || true; fi
  sudo rm -rf -- "$test_root" "$helper"
}
trap cleanup EXIT

if [[ "$(id -u)" == "0" ]]; then
  echo "Run this qualification as an unprivileged CI user with passwordless sudo." >&2
  exit 2
fi
if ! sudo -n true 2>/dev/null; then
  echo "Passwordless sudo is required to create isolated test UIDs." >&2
  exit 2
fi

sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$service_user"
service_uid_created=1
sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$app_plugin_user"
app_uid_created=1

service_uid="$(id -u "$service_user")"
app_plugin_uid="$(id -u "$app_plugin_user")"
[[ "$service_uid" != "$app_plugin_uid" ]] || { echo "FAIL: application/plugin UID aliases archive service UID" >&2; exit 1; }
service_shell="$(getent passwd "$service_user" | cut -d: -f7)"
[[ "$service_shell" == "/usr/sbin/nologin" ]] || { echo "FAIL: archive service account has an interactive shell" >&2; exit 1; }
service_groups="$(id -G "$service_user")"
[[ "$service_groups" == "$(id -g "$service_user")" ]] || { echo "FAIL: archive service account has unexpected supplementary groups" >&2; exit 1; }

cc -DRE_TESTING -std=c11 -Wall -Wextra -Werror -O2 -pthread \
  -I"$repo_root/tests/native" \
  "$repo_root/tests/native/native_dirfd_capability.c" \
  "$repo_root/tests/native/native_dirfd_service_uid_boundary_test.c" \
  -o "$helper"

printf '%s' "outside-sentinel-must-remain" > "$test_root/sentinel"
sudo chmod 0644 "$test_root/sentinel"
sudo chown root:root "$test_root"
sudo chmod 0755 "$test_root"
sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$archive_dir"
sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$restore_dir"
sudo install -d -o "$service_user" -g "$service_user" -m 0700 "$collision_dir"

sudo -u "$service_user" -- "$helper" "$archive_dir" seed

# Application/plugin UID is distinct and cannot inspect or mutate service state.
if sudo -u "$app_plugin_user" -- cat "$archive_dir/candidate.dat" >/dev/null 2>&1; then
  echo "FAIL: application/plugin UID read private archive data" >&2; exit 1
fi
if sudo -u "$app_plugin_user" -- mv "$archive_dir/candidate.dat" "$archive_dir/candidate.saved" 2>/dev/null; then
  echo "FAIL: application/plugin UID renamed the service candidate" >&2; exit 1
fi
if sudo -u "$app_plugin_user" -- ln -s "$test_root/sentinel" "$archive_dir/candidate.dat" 2>/dev/null; then
  echo "FAIL: application/plugin UID substituted a symlink" >&2; exit 1
fi
if sudo -u "$app_plugin_user" -- rm "$archive_dir/candidate.dat" 2>/dev/null; then
  echo "FAIL: application/plugin UID unlinked the service candidate" >&2; exit 1
fi
[[ "$(cat "$test_root/sentinel")" == "outside-sentinel-must-remain" ]]

sudo -u "$service_user" -- "$helper" "$archive_dir" cleanup
if sudo -u "$service_user" -- test -e "$archive_dir/candidate.dat"; then
  echo "FAIL: service cleanup did not remove its candidate" >&2; exit 1
fi
[[ "$(cat "$test_root/sentinel")" == "outside-sentinel-must-remain" ]]

# Existing process-crash stage test: restart must retain the unpublished stage.
set +e
sudo -u "$service_user" -- "$helper" "$archive_dir" crash-stage
crash_status=$?
set -e
[[ "$crash_status" == "73" ]] || { echo "FAIL: expected simulated crash exit 73, got $crash_status" >&2; exit 1; }
sudo -u "$service_user" -- "$helper" "$archive_dir" recover
sudo -u "$app_plugin_user" -- test ! -r "$archive_dir/.stage-crash-recovery.tmp"

# Crash after cross-directory quarantine rename; restart restores if destination is free.
set +e
sudo -u "$service_user" -- "$helper" "$restore_dir" quarantine-crash
crash_status=$?
set -e
[[ "$crash_status" == "74" ]] || { echo "FAIL: expected quarantine crash exit 74, got $crash_status" >&2; exit 1; }
sudo -u "$service_user" -- "$helper" "$restore_dir" restore-no-collision

# Same crash boundary, but an unexpected destination object now exists. NOREPLACE
# must return EEXIST and preserve both the replacement and quarantined original.
set +e
sudo -u "$service_user" -- "$helper" "$collision_dir" quarantine-crash
crash_status=$?
set -e
[[ "$crash_status" == "74" ]] || { echo "FAIL: expected collision crash exit 74, got $crash_status" >&2; exit 1; }
sudo -u "$service_user" -- "$helper" "$collision_dir" restore-collision
sudo -u "$service_user" -- test -f "$collision_dir/candidate.dat"
sudo -u "$service_user" -- test -f "$collision_dir/quarantine/candidate.dat"
[[ "$(cat "$test_root/sentinel")" == "outside-sentinel-must-remain" ]]

echo "PASS: app/plugin UID isolation; service-only mutation; process restart; quarantine restore; restore collision retained both objects."
