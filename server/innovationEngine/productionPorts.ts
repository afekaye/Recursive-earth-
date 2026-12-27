import type { NativeReceiptDescriptorAddon } from "../receiptArchive/nativeCapability.ts";

/**
 * These ports define the production integration seam only. Implementations must
 * provide durable semantics; shape validation below does not certify durability,
 * consensus, authentication, or crash recovery.
 */
export interface CanonicalJournalPort<AppendCommand = unknown, Snapshot = unknown, Receipt = unknown> {
  appendDurably(command: AppendCommand): Promise<Receipt>;
  readSnapshot(): Promise<Snapshot>;
  restoreSnapshot(snapshot: Snapshot, expectedHead: string): Promise<Receipt>;
}

export interface LeaseHistoryPort<GrantCommand = unknown, Snapshot = unknown, Receipt = unknown> {
  appendGrantDurably(command: GrantCommand): Promise<Receipt>;
  readVerifiedHistory(): Promise<Snapshot>;
  restoreVerifiedHistory(snapshot: Snapshot, expectedHead: string): Promise<Receipt>;
}

export interface EmergencyStopOutboxPort<Event = unknown, Pending = unknown, Receipt = unknown> {
  enqueueDurably(event: Event): Promise<Receipt>;
  listPending(limit: number): Promise<readonly Pending[]>;
  acknowledgeDurably(pending: Pending, acknowledgement: unknown): Promise<Receipt>;
}

export interface AuthenticatedPeerTransportPort<Event = unknown, Acknowledgement = unknown> {
  publish(event: Event): Promise<Acknowledgement>;
  verifyAcknowledgement(event: Event, acknowledgement: Acknowledgement): Promise<boolean>;
}

export interface CrossDirectoryTransactionPort<Plan = unknown, Receipt = unknown> {
  commit(plan: Plan): Promise<Receipt>;
  recover(): Promise<void>;
}

export interface OwnerProofLifecyclePort<Proof = unknown, Reservation = unknown, Receipt = unknown> {
  reserve(proof: Proof): Promise<Reservation>;
  consume(reservation: Reservation): Promise<Receipt>;
  reconcilePendingUnknownReadOnly(): Promise<readonly unknown[]>;
}

export interface ProductionInnovationEnginePorts {
  journal: CanonicalJournalPort;
  leaseHistory: LeaseHistoryPort;
  emergencyStopOutbox: EmergencyStopOutboxPort;
  peerTransport: AuthenticatedPeerTransportPort;
  transactions: CrossDirectoryTransactionPort;
  ownerProof: OwnerProofLifecyclePort;
  nativeDescriptor: NativeReceiptDescriptorAddon;
}

const REQUIRED_METHODS = {
  journal: ["appendDurably", "readSnapshot", "restoreSnapshot"],
  leaseHistory: ["appendGrantDurably", "readVerifiedHistory", "restoreVerifiedHistory"],
  emergencyStopOutbox: ["enqueueDurably", "listPending", "acknowledgeDurably"],
  peerTransport: ["publish", "verifyAcknowledgement"],
  transactions: ["commit", "recover"],
  ownerProof: ["reserve", "consume", "reconcilePendingUnknownReadOnly"],
  nativeDescriptor: ["openTrusted", "openTrustedAsync"],
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertMethods(name: string, value: unknown, methods: readonly string[]): void {
  if (!isRecord(value) || methods.some(method => typeof value[method] !== "function")) {
    throw new Error(`innovation_engine_production_port_incomplete:${name}`);
  }
}

/**
 * Fail-closed structural binding for the production service composition root.
 * It performs no I/O, opens no directories, and does not claim the supplied
 * adapters have passed semantic qualification.
 */
export function createProductionInnovationEngineBoundary(
  ports: ProductionInnovationEnginePorts
): Readonly<ProductionInnovationEnginePorts> {
  if (!isRecord(ports)) throw new Error("innovation_engine_production_ports_missing");
  for (const [name, methods] of Object.entries(REQUIRED_METHODS)) {
    assertMethods(name, ports[name as keyof ProductionInnovationEnginePorts], methods);
  }
  return Object.freeze({ ...ports });
}
