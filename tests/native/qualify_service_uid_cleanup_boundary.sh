#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$(dirname "$(dirname "\${BASH_SOURCE[0]}")")")" && pwd)"
suffix="$$"
service_user="rearcsvc\${suffix}"
attacker_user="rearcatt\${suffix}"
service_uid_created=0
attacker_uid_created=0
test_root="$(mktemp -d /tmp/re-native-service-boundary-XXXXXX)"
archive_dir="\${test_root}/archive"
helper="/tmp/native_dirfd_service_uid_boundary_test"

cleanup() {
  if [[ "\${service_uid_created}" == "1" ]]; then sudo userdel "\${service_user}" >/dev/null 2>&1 || true; fi
  if [[ "\${attacker_uid_created}" == "1" ]]; then sudo userdel "\${attacker_user}" >/dev/null 2>&1 || true; fi
  sudo rm -rf -- "\${test_root}" "\${helper}"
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

sudo useradd --system --no-create-home --shell /usr/sbin/nologin "\${service_user}"
service_uid_created=1
sudo useradd --system --no-create-home --shell /usr/sbin/nologin "\${attacker_user}"
attacker_uid_created=1

cc -DRE_TESTING -std=c11 -Wall -Wextra -Werror -O2 -pthread \
  -I"\${repo_root}/tests/native" \
  "\${repo_root}/tests/native/native_dirfd_capability.c" \
  "\${repo_root}/tests/native/native_dirfd_service_uid_boundary_test.c" \
  -o "\${helper}"

sudo chown root:root "\${test_root}"
sudo chmod 0755 "\${test_root}"
sudo install -d -o "\${service_user}" -g "\${service_user}" -m 0700 "\${archive_dir}"
printf '%s' "outside-sentinel-must-remain" > "\${test_root}/sentinel"
sudo chmod 0644 "\${test_root}/sentinel"

sudo -u "\${service_user}" -- "\${helper}" "\${archive_dir}" seed

if sudo -u "\${attacker_user}" -- mv "\${archive_dir}/candidate.dat" "\${archive_dir}/candidate.saved" 2>/dev/null; then
  echo "FAIL: attacker UID renamed the service candidate" >&2; exit 1
fi
if sudo -u "\${attacker_user}" -- ln -s "\${test_root}/sentinel" "\${archive_dir}/candidate.dat" 2>/dev/null; then
  echo "FAIL: attacker UID substituted a symlink" >&2; exit 1
fi
if sudo -u "\${attacker_user}" -- rm "\${archive_dir}/candidate.dat" 2>/dev/null; then
  echo "FAIL: attacker UID unlinked the service candidate" >&2; exit 1
fi
[[ "$(cat "\${test_root}/sentinel")" == "outside-sentinel-must-remain" ]]

sudo -u "\${service_user}" -- "\${helper}" "\${archive_dir}" cleanup
if sudo -u "\${service_user}" -- test -e "\${archive_dir}/candidate.dat"; then
  echo "FAIL: service cleanup did not remove its candidate" >&2; exit 1
fi
[[ "$(cat "\${test_root}/sentinel")" == "outside-sentinel-must-remain" ]]

set +e
sudo -u "\${service_user}" -- "\${helper}" "\${archive_dir}" crash-stage
crash_status=$?
set -e
[[ "\${crash_status}" == "73" ]] || { echo "FAIL: expected simulated crash exit 73, got \${crash_status}" >&2; exit 1; }

if sudo -u "\${attacker_user}" -- mv "\${archive_dir}/.stage-crash-recovery.tmp" "\${archive_dir}/.stage-attacker.tmp" 2>/dev/null; then
  echo "FAIL: attacker UID replaced crash-left stage" >&2; exit 1
fi
sudo -u "\${service_user}" -- "\${helper}" "\${archive_dir}" recover
sudo -u "\${service_user}" -- test -f "\${archive_dir}/.stage-crash-recovery.tmp"
[[ "$(cat "\${test_root}/sentinel")" == "outside-sentinel-must-remain" ]]

echo "PASS: distinct-UID replacement attempts denied; service-UID descriptor cleanup succeeded; process-crash staging artifact retained after restart."
