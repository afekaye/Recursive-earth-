import path from "node:path";
import { RecursiveEarthStore } from "../../server/store.ts";
import {
  CanonicalEmergencyStopOutbox,
  type EmergencyStopAcknowledgementVerifier,
} from "../../server/innovationEngine/canonicalEmergencyStopOutbox.ts";
import { createNativeStoreTestDependencies } from "../helpers/nativeStoreTestDependencies.ts";

const root = process.env.RE_EMERGENCY_STOP_CRASH_ROOT;
if (!root) throw new Error("Crash fixture requires RE_EMERGENCY_STOP_CRASH_ROOT.");
let armed = false;
const store = new RecursiveEarthStore({
  dataFile: path.join(root, "recursive-earth-state.json"),
  backupRoot: root,
  nativePersistenceFactory: paths => createNativeStoreTestDependencies(paths, phase => {
    if (armed && phase === "after_intent_durable") process.exit(86);
  }),
});
const verifier: EmergencyStopAcknowledgementVerifier = {
  async resolveAuthority(_scope, authorityId, keyId) {
    return { authorityId, keyId, enabled: true, scopes: ["platform"] };
  },
  async verifyEd25519() { return false; },
};
armed = true;
await new CanonicalEmergencyStopOutbox(store, verifier).enqueue({
  eventId: "stop-crash-event",
  operationId: "stop-crash-operation",
  idempotencyKey: "stop-crash-idempotency",
  scope: "platform",
  severity: "critical",
  reasonCode: "OWNER_EMERGENCY_STOP",
  reason: "Crash recovery qualification event",
  actorId: "owner-actor",
  source: "owner-console",
  issuedAt: "2026-12-27T09:00:00.000Z",
  details: { crash: true },
});
store.close();
process.exit(0);
