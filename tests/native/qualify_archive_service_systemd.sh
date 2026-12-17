#!/usr/bin/env bash
set -euo pipefail
trap 'status=$?; echo "SYSTEMD_QUALIFICATION_ASSERTION_FAILED line=$LINENO status=$status command=$BASH_COMMAND" >&2' ERR

suffix="$$"
group="rearchipc$suffix"
service_group="rearchsvc$suffix"
service_user="rearchsvc$suffix"
client="rearchclient$suffix"
other="rearchother$suffix"
unit="recursive-earth-archive-test-$suffix"
socket_unit="$unit.socket"
service_unit="$unit.service"
state_name="recursive-earth-archive-test-$suffix"
runtime_name="re-archive-test-$suffix"
socket_path="/run/$runtime_name/archive.sock"
install_dir="/usr/lib/$unit"
state_dir="/var/lib/$state_name"
unit_dir="/run/systemd/system"
service_file="$unit_dir/$service_unit"
socket_file="$unit_dir/$socket_unit"
lock_holder_unit="$unit-lock-holder.service"
lock_holder_file="$unit_dir/$lock_holder_unit"
lock_root="$state_dir/lock-supervisor"
probe_dir=""
created_group=0
created_service_group=0
created_service_user=0
created_client=0
created_other=0

cleanup() {
  sudo systemctl stop "$lock_holder_unit" "$socket_unit" "$service_unit" >/dev/null 2>&1 || true
  sudo rm -f "$lock_holder_file" "$socket_file" "$service_file"
  sudo systemctl daemon-reload >/dev/null 2>&1 || true
  sudo rm -rf "$install_dir" "/run/$runtime_name" "$state_dir" "/var/tmp/$state_name-owner"
  if [[ -n "$probe_dir" ]]; then rm -rf "$probe_dir"; fi
  if [[ "$created_other" == 1 ]]; then sudo userdel "$other" >/dev/null 2>&1 || true; fi
  if [[ "$created_client" == 1 ]]; then sudo userdel "$client" >/dev/null 2>&1 || true; fi
  if [[ "$created_service_user" == 1 ]]; then sudo userdel "$service_user" >/dev/null 2>&1 || true; fi
  if [[ "$created_service_group" == 1 ]]; then sudo groupdel "$service_group" >/dev/null 2>&1 || true; fi
  if [[ "$created_group" == 1 ]]; then sudo groupdel "$group" >/dev/null 2>&1 || true; fi
}
on_exit() {
  local status=$?
  if [[ "$status" != 0 ]]; then
    sudo systemctl status "$lock_holder_unit" "$service_unit" "$socket_unit" --no-pager >&2 || true
    sudo journalctl -u "$lock_holder_unit" -u "$service_unit" -u "$socket_unit" --no-pager -n 120 >&2 || true
  fi
  cleanup
  exit "$status"
}
trap on_exit EXIT

if [[ "$(id -u)" == 0 ]] || ! sudo -n true 2>/dev/null; then
  echo "Run as an unprivileged CI user with passwordless sudo." >&2
  exit 2
fi
manager_state="$(sudo systemctl is-system-running 2>/dev/null || true)"
if [[ "$(ps -p 1 -o comm= | tr -d ' ')" != "systemd" ]] || [[ "$manager_state" != "running" && "$manager_state" != "degraded" ]]; then
  echo "SKIP-NOT-QUALIFIED: this runner has no live systemd manager; no systemd qualification is claimed." >&2
  exit 77
fi
for f in /tmp/native_dirfd_capability.node /tmp/native_archive_acceptor.node /tmp/native_state_lock_systemd_test; do
  [[ -f "$f" ]] || { echo "Missing compiled native addon: $f" >&2; exit 2; }
done

sudo groupadd --system "$group"; created_group=1
sudo groupadd --system "$service_group"; created_service_group=1
sudo useradd --system --no-create-home --gid "$service_group" --shell /usr/sbin/nologin "$service_user"; created_service_user=1
sudo useradd --system --no-create-home --gid "$group" --shell /usr/sbin/nologin "$client"; created_client=1
sudo useradd --system --no-create-home --gid "$group" --shell /usr/sbin/nologin "$other"; created_other=1
client_uid="$(id -u "$client")"
client_gid="$(getent group "$group" | cut -d: -f3)"
service_uid_expected="$(id -u "$service_user")"
service_gid_expected="$(getent group "$service_group" | cut -d: -f3)"

sudo install -d -o root -g root -m 0755 "$install_dir" "$install_dir/helpers" "$install_dir/native"
sudo install -m 0644 /tmp/native_dirfd_capability.node "$install_dir/native/"
sudo install -m 0644 /tmp/native_archive_acceptor.node "$install_dir/native/"
sudo install -m 0755 /tmp/native_state_lock_systemd_test "$install_dir/native/"
repo_root="$(cd "$(dirname "$(dirname "$(dirname "$0")")")" && pwd)"
sudo install -m 0644 "$repo_root/tests/helpers/nativeArchiveService.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeReceiptArchive.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeArchiveQuarantineJournal.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeReceiptExternalSort.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeReceiptOrphanRecovery.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/native/native_archive_service_fixture.cjs" "$install_dir/native/"
sudo install -m 0644 "$repo_root/tests/native/native_archive_service_client_test.cjs" "$install_dir/native/"
sudo install -m 0644 "$repo_root/tests/native/native_archive_service_v2_client_test.cjs" "$install_dir/native/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeArchiveSnapshotV2.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeArchiveOwnerCapabilityV2.cjs" "$install_dir/helpers/"
sudo install -m 0644 "$repo_root/tests/helpers/nativeArchiveOutcomeV2.cjs" "$install_dir/helpers/"
owner_key_dir="/var/tmp/$state_name-owner"
sudo install -d -o "$client" -g "$group" -m 0700 "$owner_key_dir"
sudo -u "$client" -- openssl genpkey -algorithm ED25519 -out "$owner_key_dir/private.pem" >/dev/null 2>&1
sudo openssl pkey -in "$owner_key_dir/private.pem" -pubout -out "$install_dir/native/owner-public.pem" >/dev/null 2>&1
sudo chmod 0644 "$install_dir/native/owner-public.pem"
sudo chmod 0400 "$owner_key_dir/private.pem"
replay_file="$owner_key_dir/replay.json"

# /tmp is mounted no-exec in the disposable systemd container. Load the addon
# from the executable, root-owned qualification directory after copying it.
probe_dir="$(mktemp -d /tmp/re-openat2-probe.XXXXXX)"
NATIVE_DIRFD_ADDON="$install_dir/native/native_dirfd_capability.node" node -e '
  const addon = require(process.env.NATIVE_DIRFD_ADDON);
  addon.openTrustedAsync(process.argv[1]).then(async directory => {
    await directory.closeAsync();
    process.stdout.write("OPENAT2_PREFLIGHT_OUTSIDE_SYSTEMD_UNIT=PASS\\n");
  }).catch(error => {
    process.stderr.write("OPENAT2_PREFLIGHT_OUTSIDE_SYSTEMD_UNIT=FAIL " +
      String(error.code || "") + " " + String(error.message || error) + "\\n");
    process.exitCode = 1;
  });
' "$probe_dir"

sudo tee "$service_file" >/dev/null <<UNIT
[Unit]
Description=Disposable Recursive Earth archive service isolation test
Requires=$socket_unit
After=local-fs.target $socket_unit

[Service]
Type=notify
NotifyAccess=all
DynamicUser=no
User=$service_user
Group=$service_group
# DynamicUser=yes implies RestrictSUIDSGID=yes on systemd. That filter
# unconditionally returns ENOSYS for openat2 because seccomp cannot inspect
# struct open_how. Use a dedicated static service UID instead; NoNewPrivileges
# and an empty capability set remain enforced.
RestrictSUIDSGID=no
StateDirectory=$state_name
StateDirectoryMode=0700
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
# Keep the service's normal system-call allowlist while explicitly permitting
# the filesystem syscall class and the two Linux primitives required by the
# descriptor-relative archive implementation. The container itself is
# disposable; this filter is the boundary under qualification here.
SystemCallFilter=@system-service @file-system openat2 renameat2
SystemCallArchitectures=native
SystemCallErrorNumber=EPERM
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
TasksMax=16
LimitNOFILE=128
KillMode=control-group
Restart=no
TimeoutStopSec=30s
Environment=NODE_OPTIONS=--jitless
Environment=RE_ARCHIVE_ROOT=/var/lib/$state_name
Environment=RE_ARCHIVE_DIRFD_ADDON=$install_dir/native/native_dirfd_capability.node
Environment=RE_ARCHIVE_ACCEPTOR_ADDON=$install_dir/native/native_archive_acceptor.node
Environment=RE_ARCHIVE_ALLOWED_UID=$client_uid
Environment=RE_ARCHIVE_ALLOWED_GID=$client_gid
Environment=RE_ARCHIVE_OWNER_V2_ENABLED=1
Environment=RE_ARCHIVE_OWNER_PUBLIC_KEY=$install_dir/native/owner-public.pem
Environment=RE_ARCHIVE_OWNER_KEY_ID=test-owner-v2
Environment=RE_ARCHIVE_ID=test-archive-v2
Environment=RE_ARCHIVE_OWNER_ISSUER=recursive-earth-test-owner
Environment=RE_ARCHIVE_OWNER_AUDIENCE=recursive-earth-archive-broker
Environment=RE_ARCHIVE_OWNER_SUBJECT=test-owner-subject
Environment=RE_ARCHIVE_FAULT_MARKER=$state_dir/fault-consumed
Environment=RE_ARCHIVE_FAULT_AUTHORIZATION_ID=f0f0f0f0-0000-4000-8000-000000000001
Environment=NATIVE_DIRFD_ADDON=$install_dir/native/native_dirfd_capability.node
ExecStartPre=/usr/bin/node -e 'const a=require(process.env.NATIVE_DIRFD_ADDON); a.openTrustedAsync(process.argv[1]).then(async d=>{await d.closeAsync(); console.log("OPENAT2_PREFLIGHT_INSIDE_SYSTEMD_UNIT=PASS")}).catch(e=>{console.error("OPENAT2_PREFLIGHT_INSIDE_SYSTEMD_UNIT=FAIL",e.code||"",e.message||e);process.exit(1)})' /var/lib/$state_name
ExecStartPre=/bin/sh -ec 'if [ ! -f /var/lib/$state_name/manifest.json ]; then /usr/bin/node $install_dir/native/native_archive_service_fixture.cjs /var/lib/$state_name; fi'
ExecStart=/usr/bin/node $install_dir/helpers/nativeArchiveService.cjs
UNIT

sudo tee "$socket_file" >/dev/null <<UNIT
[Unit]
Description=Disposable Recursive Earth archive socket isolation test

[Socket]
ListenStream=$socket_path
Accept=no
SocketUser=root
SocketGroup=$group
SocketMode=0660
DirectoryMode=0755
RemoveOnStop=yes
Service=$service_unit
UNIT

sudo systemctl daemon-reload
sudo systemctl start "$socket_unit"
for _ in $(seq 1 100); do
  [[ -S "$socket_path" ]] && break
  sleep 0.05
done
[[ -S "$socket_path" ]] || { echo "systemd socket did not appear" >&2; exit 1; }
mode="$(stat -c '%a' "$socket_path")"
gid="$(stat -c '%g' "$socket_path")"
[[ "$mode" == 660 && "$gid" == "$client_gid" ]] || {
  echo "Socket ownership mismatch: mode=$mode gid=$gid expected mode=660 gid=$client_gid" >&2; exit 1;
}

sudo -u "$client" -- env RE_ARCHIVE_SOCKET="$socket_path" node "$install_dir/native/native_archive_service_client_test.cjs" authorized
sudo -u "$client" -- env RE_ARCHIVE_SOCKET="$socket_path" RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$owner_key_dir/private.pem" RE_ARCHIVE_REPLAY_FILE="$replay_file" node "$install_dir/native/native_archive_service_v2_client_test.cjs" authorized
for _ in $(seq 1 100); do
  active="$(sudo systemctl show -p ActiveState --value "$service_unit" 2>/dev/null || true)"
  [[ "$active" == active ]] && break
  sleep 0.05
done
[[ "$(sudo systemctl show -p DynamicUser --value "$service_unit")" == no ]]
[[ "$(sudo systemctl show -p User --value "$service_unit")" == "$service_user" ]]
[[ "$(sudo systemctl show -p Group --value "$service_unit")" == "$service_group" ]]
service_pid="$(sudo systemctl show -p MainPID --value "$service_unit")"
[[ "$service_pid" =~ ^[0-9]+$ && "$service_pid" -gt 1 ]]
uid_fields="$(sudo awk '/^Uid:/ {print $2, $3, $4, $5}' "/proc/$service_pid/status")"
read -r real_uid effective_uid saved_uid fs_uid <<<"$uid_fields"
service_uid="$real_uid"
[[ "$service_uid" =~ ^[0-9]+$ && "$service_uid" -gt 0 ]]
[[ "$service_uid" == "$service_uid_expected" ]]
[[ "$effective_uid" == "$service_uid" && "$saved_uid" == "$service_uid" && "$fs_uid" == "$service_uid" ]]
gid_fields="$(sudo awk '/^Gid:/ {print $2, $3, $4, $5}' "/proc/$service_pid/status")"
read -r real_gid effective_gid saved_gid fs_gid <<<"$gid_fields"
[[ "$real_gid" == "$effective_gid" && "$real_gid" == "$saved_gid" && "$real_gid" == "$fs_gid" ]]
[[ "$real_gid" == "$service_gid_expected" ]]
sudo -u "$client" -- test ! -r "$state_dir/manifest.json"
# Verify every Linux capability set, not only the currently effective set.
for capability_field in CapInh CapPrm CapEff CapBnd CapAmb; do
  capability_value="$(sudo awk -v key="$capability_field:" '$1 == key {print $2}' "/proc/$service_pid/status")"
  [[ "$capability_value" == "0000000000000000" ]] || {
    echo "Unexpected $capability_field on archive service: $capability_value" >&2; exit 1;
  }
done
# The kernel may report the primary service GID in Groups after systemd's
# credential setup. Permit that one expected GID, but reject every additional
# group so the service receives no ambient group privileges.
supplementary_groups="$(sudo awk '/^Groups:/ {$1=""; sub(/^ /,""); print}' "/proc/$service_pid/status")"
if [[ -n "$supplementary_groups" ]]; then
  read -r -a observed_groups <<<"$supplementary_groups"
  [[ "${#observed_groups[@]}" == 1 && "${observed_groups[0]}" == "$service_gid_expected" ]] || {
    echo "Unexpected supplementary groups on archive service: $supplementary_groups (expected none or primary GID $service_gid_expected)" >&2; exit 1;
  }
fi
no_new_privs="$(sudo awk '/^NoNewPrivs:/ {print $2}' "/proc/$service_pid/status")"
[[ "$no_new_privs" == 1 ]]
sudo grep -Fq "$unit" "/proc/$service_pid/cgroup"
[[ "$(sudo systemctl show -p NoNewPrivileges --value "$service_unit")" == yes ]]
[[ "$(sudo systemctl show -p RestrictSUIDSGID --value "$service_unit")" == no ]]
[[ "$(sudo systemctl show -p ProtectSystem --value "$service_unit")" == strict ]]
[[ "$(sudo systemctl show -p PrivateTmp --value "$service_unit")" == yes ]]
[[ "$(sudo systemctl show -p SystemCallArchitectures --value "$service_unit")" == native ]]
# A successful service start requires ExecStartPre to complete. Also assert its
# explicit openat2 marker so this qualification cannot pass on socket checks alone.
sudo journalctl -u "$service_unit" --no-pager -o cat |
  grep -Fq "OPENAT2_PREFLIGHT_INSIDE_SYSTEMD_UNIT=PASS"

sudo -u "$other" -- env RE_ARCHIVE_SOCKET="$socket_path" node "$install_dir/native/native_archive_service_client_test.cjs" unauthorized

# Keep the socket unit active. A new authorized connection must reactivate
# the stopped service and pass startup verification/replay before health.
sudo systemctl stop "$service_unit"
sudo -u "$client" -- env RE_ARCHIVE_SOCKET="$socket_path" RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$owner_key_dir/private.pem" RE_ARCHIVE_REPLAY_FILE="$replay_file" node "$install_dir/native/native_archive_service_v2_client_test.cjs" fault
for _ in $(seq 1 100); do
  state="$(sudo systemctl show -p ActiveState --value "$service_unit" 2>/dev/null || true)"
  [[ "$state" != active ]] && break
  sleep 0.05
done
sudo systemctl reset-failed "$service_unit" >/dev/null 2>&1 || true
sudo -u "$client" -- env RE_ARCHIVE_SOCKET="$socket_path" RE_ARCHIVE_ID=test-archive-v2 RE_ARCHIVE_OWNER_PRIVATE_KEY="$owner_key_dir/private.pem" RE_ARCHIVE_REPLAY_FILE="$replay_file" node "$install_dir/native/native_archive_service_v2_client_test.cjs" replay
for _ in $(seq 1 100); do
  active="$(sudo systemctl show -p ActiveState --value "$service_unit" 2>/dev/null || true)"
  [[ "$active" == active ]] && break
  sleep 0.05
done
[[ "$active" == active ]]

# Qualify the actual systemd cgroup teardown boundary with a synthetic native
# lock holder. Its grandchild ignores SIGTERM while retaining the inherited
# lock OFD. KillMode=control-group plus TimeoutStopSec escalation must remove
# that descendant before the same service identity can acquire a successor.
sudo install -d -o "$service_user" -g "$service_group" -m 0700 "$lock_root"
sudo tee "$lock_holder_file" >/dev/null <<UNIT
[Unit]
Description=Disposable Recursive Earth inherited-lock cgroup containment test
After=local-fs.target

[Service]
Type=simple
User=$service_user
Group=$service_group
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
TasksMax=16
LimitNOFILE=128
KillMode=control-group
KillSignal=SIGTERM
SendSIGKILL=yes
TimeoutStopSec=1s
Restart=no
ReadWritePaths=$lock_root
SystemCallFilter=@system-service @file-system
SystemCallArchitectures=native
ExecStart=$install_dir/native/native_state_lock_systemd_test hold $lock_root
UNIT
sudo systemctl daemon-reload
sudo systemctl start "$lock_holder_unit"
ready=0
for _ in $(seq 1 100); do
  if sudo journalctl -u "$lock_holder_unit" --no-pager -o cat 2>/dev/null | grep -Fq "LOCK_GRANDCHILD_READY"; then ready=1; break; fi
  sleep 0.05
done
[[ "$ready" == 1 ]]
# Capture the live cgroup path before stopping the unit. A blank value is a
# qualification failure, never a reason to silently skip the teardown check.
control_group="$(sudo systemctl show -p ControlGroup --value "$lock_holder_unit")"
[[ -n "$control_group" && "$control_group" == /* && "$control_group" != *".."* ]]
[[ -d "/sys/fs/cgroup$control_group" ]]
if sudo -u "$service_user" -- "$install_dir/native/native_state_lock_systemd_test" probe "$lock_root"; then
  echo "FAIL: successor acquired while systemd lock-holder cgroup was still live." >&2
  exit 1
fi
sudo systemctl stop "$lock_holder_unit"
lock_holder_state="$(sudo systemctl show -p ActiveState --value "$lock_holder_unit")"
# systemd records TimeoutStopSec escalation as Result=timeout / ActiveState=failed
# even when KillMode=control-group has successfully removed every process.
[[ "$lock_holder_state" == inactive || "$lock_holder_state" == failed ]]
for _ in $(seq 1 100); do
  [[ ! -e "/sys/fs/cgroup$control_group" ]] && break
  sleep 0.05
done
[[ ! -e "/sys/fs/cgroup$control_group" ]]
# Only after the old service cgroup is confirmed absent may a successor probe
# acquire and validate the persistent lock inode/fencing ledger.
sudo -u "$service_user" -- "$install_dir/native/native_state_lock_systemd_test" probe "$lock_root"
sudo systemctl reset-failed "$lock_holder_unit" >/dev/null 2>&1 || true
echo "PASS: real systemd KillMode=control-group escalates against SIGTERM-ignoring lock grandchild; successor acquisition succeeds only after cgroup teardown."
echo "PASS: real systemd dedicated service UID, socket activation, 0660 group ACL, service hardening, peer UID rejection and stop/restart replay."

# The systemd qualification container is launched --privileged. Run the real
# bind-mount plus unmount/remount test as root and fail if capability is absent.
sudo env REQUIRE_BIND_MOUNT=1 NATIVE_DIRFD_ADDON="$install_dir/native/native_dirfd_capability.node" node tests/native/native_dirfd_capability_node_test.cjs
