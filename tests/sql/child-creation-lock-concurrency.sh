#!/usr/bin/env bash
set -euo pipefail
export PGPASSWORD=postgres
PSQL=(psql -X -h 127.0.0.1 -U postgres -d recursive_earth_test -v ON_ERROR_STOP=1 -qAt)
APP=20000000-0000-4000-8000-000000000001
OWNER=10000000-0000-4000-8000-000000000001
DELEGATE=10000000-0000-4000-8000-000000000002
wait_for_sleep() {
  local app="$1"
  for _ in $(seq 1 100); do
    if "${PSQL[@]}" -c "SELECT 1 FROM pg_stat_activity WHERE application_name='$app' AND wait_event='PgSleep' LIMIT 1" | grep -q 1; then return 0; fi
    sleep 0.05
  done
  echo "Timed out waiting for controlled creator transaction ($app)" >&2
  return 1
}
assert_waited() {
  local elapsed="$1" label="$2"
  if (( elapsed < 1400 )); then echo "$label did not block on authorization row lock (elapsed ${elapsed}ms)" >&2; exit 1; fi
  echo "PASS: $label waited ${elapsed}ms for the authorization lock"
}
# Revocation committed first: creation must fail and write nothing.
"${PSQL[@]}" -c "UPDATE child_lock_test.app_access SET status='revoked' WHERE id='30000000-0000-4000-8000-000000000001'"
if "${PSQL[@]}" -c "SELECT child_lock_test.create_child('$APP','$DELEGATE','delegated')" >/dev/null 2>&1; then
  echo "FAIL: creation succeeded after revocation" >&2; exit 1
fi
test "$("${PSQL[@]}" -c "SELECT count(*) FROM child_lock_test.created_children")" = "0"
echo "PASS: revoke-first denies delegated creation without partial write"
# Creation takes SHARE locks first; revocation must wait until it commits.
"${PSQL[@]}" -c "UPDATE child_lock_test.app_access SET status='active' WHERE id='30000000-0000-4000-8000-000000000001'"
(PGAPPNAME=creator_access "${PSQL[@]}" -c "BEGIN; SELECT child_lock_test.create_child('$APP','$DELEGATE','delegated'); SELECT pg_sleep(2); COMMIT") &
creator=$!
wait_for_sleep creator_access
start=$(date +%s%3N)
"${PSQL[@]}" -c "UPDATE child_lock_test.app_access SET status='revoked' WHERE id='30000000-0000-4000-8000-000000000001'"
elapsed=$(( $(date +%s%3N) - start ))
wait "$creator"
assert_waited "$elapsed" "Delegated access revocation"
test "$("${PSQL[@]}" -c "SELECT count(*) FROM child_lock_test.created_children WHERE authorization_kind='delegated'")" = "1"
echo "PASS: creation-first commits before delegated revocation"
# Identity deactivation also waits on the identity SHARE lock.
"${PSQL[@]}" -c "TRUNCATE child_lock_test.created_children RESTART IDENTITY; UPDATE child_lock_test.app_access SET status='active'; UPDATE child_lock_test.identities SET status='active' WHERE id='$DELEGATE'"
(PGAPPNAME=creator_identity "${PSQL[@]}" -c "BEGIN; SELECT child_lock_test.create_child('$APP','$DELEGATE','delegated'); SELECT pg_sleep(2); COMMIT") &
creator=$!
wait_for_sleep creator_identity
start=$(date +%s%3N)
"${PSQL[@]}" -c "UPDATE child_lock_test.identities SET status='inactive' WHERE id='$DELEGATE'"
elapsed=$(( $(date +%s%3N) - start ))
wait "$creator"
assert_waited "$elapsed" "Identity deactivation"
test "$("${PSQL[@]}" -c "SELECT count(*) FROM child_lock_test.created_children")" = "1"
echo "PASS: creation-first commits before identity deactivation"
# Owner grant deletion waits on the Owner grant SHARE lock.
"${PSQL[@]}" -c "TRUNCATE child_lock_test.created_children RESTART IDENTITY; UPDATE child_lock_test.identities SET status='active' WHERE id='$OWNER'"
(PGAPPNAME=creator_owner "${PSQL[@]}" -c "BEGIN; SELECT child_lock_test.create_child('$APP','$OWNER','owner'); SELECT pg_sleep(2); COMMIT") &
creator=$!
wait_for_sleep creator_owner
start=$(date +%s%3N)
"${PSQL[@]}" -c "DELETE FROM child_lock_test.app_owners WHERE app_id='$APP' AND identity_id='$OWNER'"
elapsed=$(( $(date +%s%3N) - start ))
wait "$creator"
assert_waited "$elapsed" "Owner grant deletion"
test "$("${PSQL[@]}" -c "SELECT count(*) FROM child_lock_test.created_children")" = "1"
echo "PASS: creation-first commits before Owner grant deletion"
