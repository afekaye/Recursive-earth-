#!/usr/bin/env bash
set -euo pipefail

tmp_dir="$(mktemp -d)"
base_state="$(psql -X -A -t -h 127.0.0.1 -U postgres -d recursive_earth_test -v ON_ERROR_STOP=1 \
  -c "SET ROLE service_role; SELECT public.read_recursive_earth_recoin_snapshot()->>'revision';")"
base_revision="$(printf '%s\n' "$base_state" | tail -n 1)"
if ! [[ "$base_revision" =~ ^[0-9]+$ ]]; then
  echo "Could not read authoritative base revision: $base_revision"
  exit 1
fi
expected_revision="$base_revision"
expected_final_revision="$((base_revision + 1))"
trap 'rm -rf "$tmp_dir"' EXIT

psql -X -A -t -h 127.0.0.1 -U postgres -d recursive_earth_test -v ON_ERROR_STOP=1 \
  -c "SET ROLE service_role; SELECT public.commit_recursive_earth_recoin_snapshot($expected_revision, '20000000-0000-4000-8000-000000000001', '{\"schema_version\":1,\"marker\":\"device-a\"}'::jsonb, 'device-a', 'device-a@example.invalid', 'wallet_transfer');" \
  > "$tmp_dir/device-a.out" &
pid_a=$!

psql -X -A -t -h 127.0.0.1 -U postgres -d recursive_earth_test -v ON_ERROR_STOP=1 \
  -c "SET ROLE service_role; SELECT public.commit_recursive_earth_recoin_snapshot($expected_revision, '20000000-0000-4000-8000-000000000002', '{\"schema_version\":1,\"marker\":\"device-b\"}'::jsonb, 'device-b', 'device-b@example.invalid', 'wallet_transfer');" \
  > "$tmp_dir/device-b.out" &
pid_b=$!

wait "$pid_a"
wait "$pid_b"

success_count="$( (grep -h -o '"ok": true' "$tmp_dir/device-a.out" "$tmp_dir/device-b.out" || true) | wc -l | tr -d ' ')"
conflict_count="$( (grep -h -o '"ok": false' "$tmp_dir/device-a.out" "$tmp_dir/device-b.out" || true) | wc -l | tr -d ' ')"

if [ "$success_count" != "1" ] || [ "$conflict_count" != "1" ]; then
  echo "Expected exactly one concurrent commit and one conflict."
  cat "$tmp_dir/device-a.out"
  cat "$tmp_dir/device-b.out"
  exit 1
fi

final_state="$(psql -X -A -t -h 127.0.0.1 -U postgres -d recursive_earth_test -v ON_ERROR_STOP=1 \
  -c "SET ROLE service_role; SELECT public.read_recursive_earth_recoin_snapshot()->>'revision';")"
final_revision="$(printf '%s\n' "$final_state" | tail -n 1)"
if [ "$final_revision" != "$expected_final_revision" ]; then
  echo "Expected final revision $expected_final_revision after exactly one concurrent commit; got $final_revision"
  exit 1
fi

echo "Concurrent two-device CAS passed: one commit, one stale-revision conflict, final revision $final_revision."
