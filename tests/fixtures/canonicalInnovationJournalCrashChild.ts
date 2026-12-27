import path from "node:path";
import { RecursiveEarthStore } from "../../server/store.ts";
import { CanonicalInnovationJournal } from "../../server/innovationEngine/canonicalJournal.ts";
import { createNativeStoreTestDependencies } from "../helpers/nativeStoreTestDependencies.ts";

const root = process.env.RE_CANONICAL_JOURNAL_CRASH_ROOT;
if (!root) throw new Error("Crash fixture requires RE_CANONICAL_JOURNAL_CRASH_ROOT.");
let armed = false;
const store = new RecursiveEarthStore({
  dataFile: path.join(root, "recursive-earth-state.json"),
  backupRoot: root,
  nativePersistenceFactory: paths => createNativeStoreTestDependencies(paths, phase => {
    if (armed && phase === "after_intent_durable") process.exit(86);
  }),
});
armed = true;
await new CanonicalInnovationJournal(store).appendDurably({
  operationId: "op-crash-recovery",
  idempotencyKey: "idem-crash-recovery",
  eventType: "TASK.CREATED",
  payload: { task_id: "task-crash-recovery" },
  actor: "owner:crash-fixture",
});
store.close();
process.exit(0);
