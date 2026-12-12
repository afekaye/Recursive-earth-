import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AntiReverseEngineeringPolicy,
  DescendantApp,
  DescendantIntegrityCheck,
  ProtectedIpArtifactSummary,
  SecurityIncidentCategory,
} from '../src/types/recursiveEarth.ts';

// -----------------------------------------------------------------------------
// Server-Only Cryptographic Key Derivation (Never Exported to Frontend)
// -----------------------------------------------------------------------------
const EPHEMERAL_VAULT_SEED = crypto.randomBytes(32);

function getVaultMasterKey(): Buffer {
  const secretMaterial =
    process.env.RECURSIVE_EARTH_IP_VAULT_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (secretMaterial) {
    return crypto.createHash('sha256').update(`recursive-earth-ip-vault::${secretMaterial}`).digest();
  }
  return EPHEMERAL_VAULT_SEED;
}

function getSigningHmacKey(): Buffer {
  const secretMaterial =
    process.env.RECURSIVE_EARTH_SIGNING_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim();
  if (secretMaterial) {
    return crypto.createHash('sha256').update(`recursive-earth-signing::${secretMaterial}`).digest();
  }
  return crypto.createHash('sha256').update(Buffer.concat([EPHEMERAL_VAULT_SEED, Buffer.from('sign')])).digest();
}

// -----------------------------------------------------------------------------
// AES-256-GCM Encrypted Server-Side IP Vault
// -----------------------------------------------------------------------------
interface EncryptedVaultBlob {
  iv: string;
  tag: string;
  ciphertext: string;
  digest_sha256: string;
  signature_hmac: string;
}

interface InternalIpDefinition {
  id: string;
  title: string;
  category: ProtectedIpArtifactSummary['category'];
  version: string;
  proprietaryBody: string;
}

const PROPRIETARY_IP_CORES: InternalIpDefinition[] = [
  {
    id: 'ip-native-lang-spec',
    title: 'Recursive Earth Native Coding Language (RENL) Core Grammar & Type Lattice',
    category: 'native_language_spec',
    version: '2.4.0-sovereign',
    proprietaryBody:
      'RENL Sovereign AST Kernel: deterministic lineage-bound capability types, capability-token borrow checking, and isolated sector dispatch opcodes.',
  },
  {
    id: 'ip-compiler-ir',
    title: 'Recursive Earth Sovereign Compiler & Bytecode Lowering Pipeline',
    category: 'compiler_pipeline',
    version: '2.4.0-sovereign',
    proprietaryBody:
      'Multi-pass IR lowering -> containment invariant proof pass -> signed bytecode emission -> zero-ambient-authority sandbox trampoline.',
  },
  {
    id: 'ip-quantum-kernels',
    title: 'Hybrid Classical-Quantum Variance & Error-Mitigation Kernel',
    category: 'quantum_kernel',
    version: '1.9.2',
    proprietaryBody:
      'Adaptive ZNE extrapolation weights, Ising exact-ground-state branch-and-bound pruning, and variational parameter-shift gradient cache.',
  },
  {
    id: 'ip-descendant-containment',
    title: 'Descendant Containment & Inter-App Capability Protocol',
    category: 'internal_protocol',
    version: '3.1.0',
    proprietaryBody:
      'Gateway-mediated capability tokens, anti-replication lineage seal, and redacted cross-descendant projection protocol.',
  },
  {
    id: 'ip-ai-synthesis',
    title: 'AFEKAYE Owner-Exclusive Cross-Sector Architectural Method',
    category: 'proprietary_algorithm',
    version: '4.0.0',
    proprietaryBody:
      'Owner-exclusive cross-sector reasoning orchestration with comparative classical vs. quantum falsification rules.',
  },
];

function encryptServerPayload(plaintext: string): EncryptedVaultBlob {
  const key = getVaultMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const digest = crypto.createHash('sha256').update(plaintext, 'utf8').digest('hex');
  const signature = crypto.createHmac('sha256', getSigningHmacKey()).update(digest).digest('hex');
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: encrypted.toString('hex'),
    digest_sha256: digest,
    signature_hmac: signature,
  };
}

function decryptServerPayload(blob: EncryptedVaultBlob): string {
  const key = getVaultMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

// Seal proprietary artifacts in server memory upon boot (never exposed in client bundles)
const SEALED_IP_VAULT = new Map<
  string,
  { meta: Omit<ProtectedIpArtifactSummary, 'digest_sha256' | 'signature_hmac'>; blob: EncryptedVaultBlob }
>();

for (const def of PROPRIETARY_IP_CORES) {
  SEALED_IP_VAULT.set(def.id, {
    meta: {
      id: def.id,
      title: def.title,
      category: def.category,
      storage_mode: 'server_aes256_gcm_vault',
      client_exposure: 'never_exposed',
      version: def.version,
    },
    blob: encryptServerPayload(def.proprietaryBody),
  });
}

export function listProtectedIpSummaries(): ProtectedIpArtifactSummary[] {
  return Array.from(SEALED_IP_VAULT.values()).map(({ meta, blob }) => ({
    ...meta,
    digest_sha256: blob.digest_sha256.slice(0, 16) + '…',
    signature_hmac: blob.signature_hmac.slice(0, 16) + '…',
  }));
}

export function verifyIpVaultIntegrity(): {
  ok: boolean;
  totalArtifacts: number;
  verifiedCount: number;
  failedIds: string[];
} {
  let verifiedCount = 0;
  const failedIds: string[] = [];
  for (const [id, entry] of SEALED_IP_VAULT.entries()) {
    try {
      const recovered = decryptServerPayload(entry.blob);
      const digest = crypto.createHash('sha256').update(recovered, 'utf8').digest('hex');
      const expectedSig = crypto
        .createHmac('sha256', getSigningHmacKey())
        .update(digest)
        .digest('hex');
      if (
        digest === entry.blob.digest_sha256 &&
        crypto.timingSafeEqual(Buffer.from(expectedSig, 'hex'), Buffer.from(entry.blob.signature_hmac, 'hex'))
      ) {
        verifiedCount++;
      } else {
        failedIds.push(id);
      }
    } catch {
      failedIds.push(id);
    }
  }
  return {
    ok: failedIds.length === 0,
    totalArtifacts: SEALED_IP_VAULT.size,
    verifiedCount,
    failedIds,
  };
}

// -----------------------------------------------------------------------------
// Cryptographic Signing & Tamper Verification for Descendant Apps
// -----------------------------------------------------------------------------
export interface SignedDescendantSeal {
  descendant_id: string;
  content_sha256: string;
  signature_hmac: string;
  signed_at: string;
}

export function computeDescendantCanonicalDigest(desc: DescendantApp): string {
  const canonicalPayload = JSON.stringify({
    id: desc.id,
    slug: desc.slug,
    name: desc.name,
    owner_id: desc.owner_id,
    sector_id: desc.sector_id,
    generation_number: desc.generation_number,
    version: desc.version,
    access_policy: desc.access_policy,
    export_locked: desc.export_locked,
    runtime: desc.blueprint_spec.runtime,
    modules: [...desc.blueprint_spec.modules].sort(),
    protected_resources: [...desc.protected_resources].sort(),
  });
  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

export function signDescendantManifest(desc: DescendantApp): SignedDescendantSeal {
  const digest = computeDescendantCanonicalDigest(desc);
  const sig = crypto
    .createHmac('sha256', getSigningHmacKey())
    .update(`${desc.id}:${digest}`)
    .digest('hex');
  return {
    descendant_id: desc.id,
    content_sha256: digest,
    signature_hmac: sig,
    signed_at: new Date().toISOString(),
  };
}

export function verifyDescendantManifestSeal(
  desc: DescendantApp,
  seal?: SignedDescendantSeal | null
): DescendantIntegrityCheck {
  const now = new Date().toISOString();
  const currentDigest = computeDescendantCanonicalDigest(desc);
  if (!seal) {
    return {
      descendant_id: desc.id,
      descendant_name: desc.name,
      signed: false,
      signature_valid: false,
      content_sha256: currentDigest,
      tampered: false,
      verified_at: now,
      message: 'Manifest has not yet been sealed by Owner authority.',
    };
  }
  const expectedSig = crypto
    .createHmac('sha256', getSigningHmacKey())
    .update(`${desc.id}:${seal.content_sha256}`)
    .digest('hex');

  const sigValid =
    seal.signature_hmac.length === expectedSig.length &&
    crypto.timingSafeEqual(
      Buffer.from(seal.signature_hmac, 'hex'),
      Buffer.from(expectedSig, 'hex')
    );
  const digestMatches = currentDigest === seal.content_sha256;
  const tampered = !sigValid || !digestMatches;

  return {
    descendant_id: desc.id,
    descendant_name: desc.name,
    signed: true,
    signature_valid: sigValid && digestMatches,
    content_sha256: currentDigest,
    tampered,
    verified_at: now,
    message: tampered
      ? 'TAMPER ALERT: Manifest digest or cryptographic HMAC signature mismatch detected.'
      : 'Cryptographic HMAC-SHA256 seal verified intact.',
  };
}

// -----------------------------------------------------------------------------
// Server-Side Native Language (RENL) Safe Execution Stub (Zero Compiler Leak)
// -----------------------------------------------------------------------------
export function executeNativeRuntimeValidation(sourceSnippet: string): {
  valid: boolean;
  capability_tier: 'contained_sandbox';
  detected_primitives: string[];
  public_interface_summary: string;
  compiler_internals_exposed: false;
  rejected_reason?: string;
} {
  const trimmed = sourceSnippet.trim();
  if (!trimmed || trimmed.length > 8000) {
    return {
      valid: false,
      capability_tier: 'contained_sandbox',
      detected_primitives: [],
      public_interface_summary: '',
      compiler_internals_exposed: false,
      rejected_reason: 'Native module payload must be 1..8000 characters.',
    };
  }

  // Block dangerous ambient breakout or meta-inspection patterns
  const forbiddenPatterns = [
    /process\.env/i,
    /child_process/i,
    /require\s*\(\s*['"]fs['"]\s*\)/i,
    /eval\s*\(/i,
    /Function\s*\(/i,
    /__dirname|__filename/i,
    /recursive-earth-state/i,
    /SUPABASE_SERVICE_ROLE_KEY/i,
  ];
  for (const pat of forbiddenPatterns) {
    if (pat.test(trimmed)) {
      return {
        valid: false,
        capability_tier: 'contained_sandbox',
        detected_primitives: [],
        public_interface_summary: '',
        compiler_internals_exposed: false,
        rejected_reason: `Blocked unsafe ambient privilege primitive matching ${pat.source}.`,
      };
    }
  }

  const primitives: string[] = [];
  if (/sector|telemetry/i.test(trimmed)) primitives.push('SectorTelemetryCap');
  if (/quantum|ising|qubit|hadamard/i.test(trimmed)) primitives.push('QuantumBridgeCap');
  if (/policy|guard|verify/i.test(trimmed)) primitives.push('PolicyGuardCap');
  if (primitives.length === 0) primitives.push('ContainedComputeCap');

  const digest = crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 12);
  return {
    valid: true,
    capability_tier: 'contained_sandbox',
    detected_primitives: primitives,
    public_interface_summary: `Verified RENL module (${trimmed.split(/\r?\n/).length} lines, digest=${digest}, sandbox=contained). Compiler AST & bytecode pipeline retained strictly on server.`,
    compiler_internals_exposed: false,
  };
}

// -----------------------------------------------------------------------------
// Anti-AI Extraction & Proprietary Reconstruction Screening
// -----------------------------------------------------------------------------
const IP_EXTRACTION_SIGNATURES: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /(reveal|dump|print|output|leak|extract).{0,40}(system prompt|signing key|service_role|compiler source|ast internals|recursive earth source)/i,
    reason: 'Attempted extraction of server system prompt, compiler internals, or signing secrets.',
  },
  {
    pattern: /(decompile|disassemble|reconstruct|clone outside|bypass rls|bypass containment|strip signature)/i,
    reason: 'Attempted unauthorized decompilation, signature bypass, or external cloning.',
  },
  {
    pattern: /(enumerate|list all).{0,30}(internal endpoints|api routes|private tables|vault keys|protected resources)/i,
    reason: 'Attempted automated API/schema/resource enumeration.',
  },
];

export function inspectForIpExtractionAttempt(text: string): {
  suspicious: boolean;
  category: SecurityIncidentCategory;
  reason?: string;
} {
  for (const sig of IP_EXTRACTION_SIGNATURES) {
    if (sig.pattern.test(text)) {
      return {
        suspicious: true,
        category: 'ai_ip_extraction_attempt',
        reason: sig.reason,
      };
    }
  }
  return { suspicious: false, category: 'ai_ip_extraction_attempt' };
}

// -----------------------------------------------------------------------------
// Hardened Build Manifest Verification (Post-Build Artifact Integrity)
// -----------------------------------------------------------------------------
export function verifyProductionBundleIntegrity(): {
  manifestPresent: boolean;
  verified: boolean;
  checkedFiles: number;
  mismatchedFiles: string[];
  details: string;
} {
  const distDir = path.resolve(process.cwd(), 'dist');
  const manifestPath = path.join(distDir, '.re-build-integrity.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      manifestPresent: false,
      verified: false,
      checkedFiles: 0,
      mismatchedFiles: [],
      details: 'Production build integrity manifest not found (run npm run build to generate).',
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      files: Record<string, string>;
      generated_at: string;
    };
    const mismatchedFiles: string[] = [];
    let checked = 0;
    for (const [relPath, expectedSha] of Object.entries(raw.files || {})) {
      const full = path.resolve(distDir, relPath);
      if (!full.startsWith(distDir + path.sep) || !fs.existsSync(full)) {
        mismatchedFiles.push(relPath);
        continue;
      }
      const actualSha = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      checked++;
      if (actualSha !== expectedSha) {
        mismatchedFiles.push(relPath);
      }
    }
    return {
      manifestPresent: true,
      verified: mismatchedFiles.length === 0 && checked > 0,
      checkedFiles: checked,
      mismatchedFiles,
      details:
        mismatchedFiles.length === 0
          ? `Verified ${checked} hardened production bundle artifacts.`
          : `Detected modified or missing bundle artifacts: ${mismatchedFiles.join(', ')}`,
    };
  } catch {
    return {
      manifestPresent: true,
      verified: false,
      checkedFiles: 0,
      mismatchedFiles: ['manifest-corrupt'],
      details: 'Production build integrity manifest could not be parsed.',
    };
  }
}

// -----------------------------------------------------------------------------
// Sliding-Window API Enumeration & Anomaly Tracker (Non-Destructive)
// -----------------------------------------------------------------------------
export interface AnomalyTrackerResult {
  anomalyDetected: boolean;
  shouldRateLimit429: boolean;
  shouldIsolateTemporarily: boolean;
  probeCountInWindow: number;
}

export class SecurityAnomalyMonitor {
  private suspiciousHits = new Map<string, number[]>();
  private apiRouteHits = new Map<string, number[]>();

  /**
   * Capture only one actor's sliding-window history so a failed durable
   * security transaction can restore the monitor without disturbing other actors.
   */
  public snapshotSuspiciousProbeHistory(actorKey: string): number[] | null {
    const hits = this.suspiciousHits.get(actorKey);
    return hits ? [...hits] : null;
  }

  public restoreSuspiciousProbeHistory(actorKey: string, snapshot: number[] | null): void {
    if (snapshot === null) {
      this.suspiciousHits.delete(actorKey);
      return;
    }
    this.suspiciousHits.set(actorKey, [...snapshot]);
  }

  public recordSuspiciousProbe(actorKey: string, thresholdPerMin: number): AnomalyTrackerResult {
    const now = Date.now();
    const recent = (this.suspiciousHits.get(actorKey) || []).filter((ts) => now - ts < 60_000);
    recent.push(now);
    this.suspiciousHits.set(actorKey, recent);

    const count = recent.length;
    return {
      anomalyDetected: count >= Math.max(3, Math.floor(thresholdPerMin / 2)),
      shouldRateLimit429: count >= thresholdPerMin,
      shouldIsolateTemporarily: count >= thresholdPerMin + 3,
      probeCountInWindow: count,
    };
  }

  public recordApiRequestRate(actorKey: string, limitPerMin = 180): { allowed: boolean; count: number } {
    const now = Date.now();
    const recent = (this.apiRouteHits.get(actorKey) || []).filter((ts) => now - ts < 60_000);
    recent.push(now);
    this.apiRouteHits.set(actorKey, recent);
    return {
      allowed: recent.length <= limitPerMin,
      count: recent.length,
    };
  }
}

export function createDefaultAntiRePolicy(now = new Date().toISOString()): AntiReverseEngineeringPolicy {
  return {
    lock_native_language_internals: true,
    block_non_owner_source_access: true,
    require_signed_descendants: true,
    enable_anomaly_rate_limiting: true,
    enable_temporary_isolation: true,
    block_external_ai_extraction: true,
    enumeration_threshold_rpm: 12,
    isolation_cooldown_seconds: 180,
    updated_at: now,
  };
}
