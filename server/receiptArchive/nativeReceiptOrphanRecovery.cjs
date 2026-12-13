'use strict';
// Production dependency of nativeReceiptArchive.cjs; read-only orphan inventory.
// Read-only orphan inventory. The manifest is the sole commit authority.
// This module deliberately does not unlink, rename, adopt, or repair any candidate.
const CANDIDATE_PATTERNS = [
  /^segment-[A-Za-z0-9._-]+$/,
  /^backup-[A-Za-z0-9._-]+$/,
  /^compact-[A-Za-z0-9._-]+$/,
  /^\.stage-[A-Za-z0-9._-]+$/,
  /^verify-run-[A-Za-z0-9._-]+\.tmp$/,
  /^\.verify-work-[a-f0-9-]{36}$/
];

function isCandidate(name) {
  return CANDIDATE_PATTERNS.some(pattern => pattern.test(name));
}

async function inspectOrphanArtifacts(root, manifest, fault) {
  if (!root || typeof root.listAsync !== 'function') throw new Error('orphan_inventory_capability_required');
  if (!manifest || !Array.isArray(manifest.segments) || !Number.isSafeInteger(manifest.generation)) {
    throw new Error('orphan_inventory_verified_manifest_required');
  }
  const referenced = new Set(manifest.segments.map(ref => ref.file));
  await fault?.('before_orphan_inventory_list');
  const names = await root.listAsync();
  await fault?.('after_orphan_inventory_list');
  const artifacts = names.filter(isCandidate).sort().map(name => ({
    name,
    status: referenced.has(name) ? 'manifest-referenced' : 'unreferenced-candidate',
    action: 'retain-pending-identity-safe-recovery'
  }));
  return Object.freeze({
    generation: manifest.generation,
    referencedCount: artifacts.filter(item => item.status === 'manifest-referenced').length,
    unreferencedCount: artifacts.filter(item => item.status === 'unreferenced-candidate').length,
    artifacts: Object.freeze(artifacts.map(item => Object.freeze(item))),
    destructiveActionsTaken: false
  });
}

module.exports = { inspectOrphanArtifacts };
