import assert from "node:assert/strict";
import test from "node:test";
import { createProductionInnovationEngineBoundary } from "../server/innovationEngine/productionPorts.ts";

function validPorts() {
  return {
    journal: { appendDurably: async () => ({}), readSnapshot: async () => ({}), restoreSnapshot: async () => ({}) },
    leaseHistory: { appendGrantDurably: async () => ({}), readVerifiedHistory: async () => ({}), restoreVerifiedHistory: async () => ({}) },
    emergencyStopOutbox: { enqueueDurably: async () => ({}), listPending: async () => [], acknowledgeDurably: async () => ({}) },
    peerTransport: { publish: async () => ({}), verifyAcknowledgement: async () => true },
    transactions: { commit: async () => ({}), recover: async () => undefined },
    ownerProof: { reserve: async () => ({}), consume: async () => ({}), reconcilePendingUnknownReadOnly: async () => [] },
    nativeDescriptor: { openTrusted: () => ({}), openTrustedAsync: async () => ({}) }
  };
}

test("production boundary accepts the complete injected service port set without I/O", () => {
  const ports = validPorts();
  const boundary = createProductionInnovationEngineBoundary(ports as never);
  assert.equal(boundary.journal, ports.journal);
  assert.equal(boundary.nativeDescriptor, ports.nativeDescriptor);
  assert.equal(Object.isFrozen(boundary), true);
});

test("production boundary fails closed when a required service port is absent", () => {
  const ports = validPorts() as unknown as Record<string, unknown>;
  delete ports.peerTransport;
  assert.throws(
    () => createProductionInnovationEngineBoundary(ports as never),
    /innovation_engine_production_port_incomplete:peerTransport/
  );
});

test("production boundary rejects a partial native descriptor loader contract", () => {
  const ports = validPorts();
  ports.nativeDescriptor = { openTrusted: () => ({}) } as never;
  assert.throws(
    () => createProductionInnovationEngineBoundary(ports as never),
    /innovation_engine_production_port_incomplete:nativeDescriptor/
  );
});
