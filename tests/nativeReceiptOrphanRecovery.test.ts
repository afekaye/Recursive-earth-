import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { inspectOrphanArtifacts } = require("./helpers/nativeReceiptOrphanRecovery.cjs") as {
  inspectOrphanArtifacts: (
    root: { listAsync: () => Promise<string[]> },
    manifest: { generation: number; segments: Array<{ file: string; sha256?: string }> },
    fault?: (phase: string) => void
  ) => Promise<{
    generation: number;
    referencedCount: number;
    unreferencedCount: number;
    artifacts: Array<{ name: string; status: string; action: string }>;
    destructiveActionsTaken: boolean;
  }>;
};
const uuid = "123e4567-e89b-42d3-a456-426614174000";

test("orphan inventory distinguishes manifest references from candidate artifacts", async () => {
  const names = [
    "segment-0001.ndjson",
    "segment-orphan.ndjson",
    "backup-export-1.ndjson",
    "compact-stage-2.tmp",
    ".stage-" + uuid + ".tmp",
    "verify-run-" + uuid + ".tmp",
    ".verify-work-" + uuid,
    "unrelated-user-file.txt"
  ];
  const report = await inspectOrphanArtifacts(
    { listAsync: async () => names },
    { generation: 9, segments: [{ file: "segment-0001.ndjson" }] }
  );
  assert.equal(report.generation, 9);
  assert.equal(report.referencedCount, 1);
  assert.equal(report.unreferencedCount, 6);
  assert.equal(report.destructiveActionsTaken, false);
  assert.deepEqual(report.artifacts.map(item => item.name), [
    ".stage-" + uuid + ".tmp",
    ".verify-work-" + uuid,
    "backup-export-1.ndjson",
    "compact-stage-2.tmp",
    "segment-0001.ndjson",
    "segment-orphan.ndjson",
    "verify-run-" + uuid + ".tmp"
  ]);
  assert.equal(report.artifacts.find(item => item.name === "segment-0001.ndjson")?.status, "manifest-referenced");
  assert.equal(report.artifacts.find(item => item.name === "segment-orphan.ndjson")?.status, "unreferenced-candidate");
  assert.ok(report.artifacts.every(item => item.action === "retain-pending-identity-safe-recovery"));
});

test("inventory output is immutable and does not require mutation capabilities", async () => {
  let listCalls = 0;
  const report = await inspectOrphanArtifacts(
    { listAsync: async () => { listCalls++; return ["segment-unreferenced.ndjson"]; } },
    { generation: 0, segments: [] }
  );
  assert.equal(listCalls, 1);
  assert.equal(report.destructiveActionsTaken, false);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.artifacts));
  assert.ok(Object.isFrozen(report.artifacts[0]));
});

test("unknown and unrelated names are not classified as archive candidates", async () => {
  const report = await inspectOrphanArtifacts(
    { listAsync: async () => ["manifest.json", "segment", "segment-../escape", "backup/", ".stage-bad name", "notes.txt"] },
    { generation: 2, segments: [] }
  );
  assert.equal(report.artifacts.length, 0);
  assert.equal(report.unreferencedCount, 0);
});

test("invalid capability or unverified manifest fails closed before inventory", async () => {
  await assert.rejects(
    inspectOrphanArtifacts({} as { listAsync: () => Promise<string[]> }, { generation: 1, segments: [] }),
    /orphan_inventory_capability_required/
  );
  await assert.rejects(
    inspectOrphanArtifacts({ listAsync: async () => [] }, { generation: -1, segments: [] }),
    /orphan_inventory_verified_manifest_required/
  );
});

test("inventory fault boundaries preserve read-only behavior", async () => {
  let listCalls = 0;
  const root = { listAsync: async () => { listCalls++; return ["segment-orphan.ndjson"]; } };
  await assert.rejects(
    inspectOrphanArtifacts(root, { generation: 1, segments: [] }, phase => {
      if (phase === "before_orphan_inventory_list") throw new Error("before-list-fault");
    }),
    /before-list-fault/
  );
  assert.equal(listCalls, 0);
  await assert.rejects(
    inspectOrphanArtifacts(root, { generation: 1, segments: [] }, phase => {
      if (phase === "after_orphan_inventory_list") throw new Error("after-list-fault");
    }),
    /after-list-fault/
  );
  assert.equal(listCalls, 1);
});
