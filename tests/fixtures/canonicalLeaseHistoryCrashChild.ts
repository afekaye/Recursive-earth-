import { createHash, createPrivateKey, sign } from "node:crypto";
import path from "node:path";
import { RecursiveEarthStore } from "../../server/store.ts";
import { CanonicalLeaseHistory, type LeaseCertificateVerifier } from "../../server/innovationEngine/canonicalLeaseHistory.ts";
import { createNativeStoreTestDependencies } from "../helpers/nativeStoreTestDependencies.ts";

const root = process.env.RE_LEASE_HISTORY_CRASH_ROOT;
if (!root) throw new Error("Crash fixture requires RE_LEASE_HISTORY_CRASH_ROOT.");
const voters = [
  { peerId: "peer-a", keyId: "key-a" },
  { peerId: "peer-b", keyId: "key-b" },
  { peerId: "peer-c", keyId: "key-c" },
];
const digest = createHash("sha256").update(JSON.stringify({
  clusterId: "cluster-main", membershipEpoch: 4, voters,
})).digest("hex");
const privateKeys = [7, 8].map(value => createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, value)]),
  format: "der", type: "pkcs8",
}));
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
const payload = {
  format_version: 1 as const, cluster_id: "cluster-main", lease_id: "lease-1",
  epoch: 1, holder_id: "agent-primary",
  issued_at: "2026-12-27T09:00:01.000Z", expires_at: "2026-12-27T10:00:01.000Z",
  membership_epoch: 4, membership_digest: digest,
};
const bytes = Buffer.from(canonical(payload));
const certificate = {
  ...payload,
  acknowledgements: privateKeys.map((key, index) => ({
    peer_id: voters[index].peerId, key_id: voters[index].keyId, algorithm: "Ed25519" as const,
    signature: sign(null, bytes, key).toString("base64url"),
  })),
};
let armed = false;
const store = new RecursiveEarthStore({
  dataFile: path.join(root, "recursive-earth-state.json"),
  backupRoot: root,
  nativePersistenceFactory: paths => createNativeStoreTestDependencies(paths, phase => {
    if (armed && phase === "after_intent_durable") process.exit(86);
  }),
});
const verifier: LeaseCertificateVerifier = {
  async resolveMembership(clusterId, membershipEpoch) {
    return { clusterId, membershipEpoch, membershipDigest: digest, voters, quorum: 2 };
  },
  async verifyEd25519(input) {
    const index = voters.findIndex(voter => voter.peerId === input.peerId && voter.keyId === input.keyId);
    if (index < 0 || index > 1) return false;
    const { createPublicKey, verify } = await import("node:crypto");
    const publicKey = createPublicKey(privateKeys[index]);
    return verify(null, Buffer.from(input.canonicalPayload), publicKey, Buffer.from(input.signature));
  },
};
armed = true;
await new CanonicalLeaseHistory(store, verifier).appendGrantDurably({
  operationId: "crash-operation", idempotencyKey: "crash-idempotency",
  actor: "agent-crash", certificate,
});
store.close();
process.exit(0);
