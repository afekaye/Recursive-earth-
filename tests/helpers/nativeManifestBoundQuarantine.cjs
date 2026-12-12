'use strict';

// Test-only manifest-bound quarantine adapter. This is deliberately not wired
// into production callers and never deletes a quarantined object.
const { withNativeWriterLock } = require('./nativeReceiptArchive.cjs');
const { quarantineCandidate, restoreQuarantined, replay } = require('./nativeArchiveQuarantineJournal.cjs');

const SEGMENT_NAME = /^segment-[A-Za-z0-9._-]{1,160}$/;
const COMPACTION_NAME = /^compact-[A-Za-z0-9._-]{1,160}$/;

function assertCandidateName(name) {
  if (typeof name !== 'string' || (!SEGMENT_NAME.test(name) && !COMPACTION_NAME.test(name))) {
    throw new Error('manifest_quarantine_candidate_name_rejected');
  }
}
function sameManifest(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
async function assertPrivateCapability(capability, label) {
  if (!capability || typeof capability.assertPrivate !== 'function') {
    throw new Error(label + '_private_capability_required');
  }
  await capability.assertPrivate();
}

/**
 * Quarantine one unreferenced segment/compaction artifact.
 * Test-only: requires private capabilities owned exclusively by a dedicated
 * service UID. This reversible move does not authorize deletion/reclamation.
 */
async function quarantineManifestUnreferenced({ archive, quarantine, journal, sourceName, quarantineName, fault }) {
  assertCandidateName(sourceName);
  if (typeof quarantineName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/.test(quarantineName)) {
    throw new Error('manifest_quarantine_destination_name_rejected');
  }
  if (!archive || !archive.root || typeof archive.verifyUnlocked !== 'function' ||
      typeof archive.loadManifest !== 'function') {
    throw new Error('manifest_quarantine_archive_required');
  }
  await assertPrivateCapability(archive.root, 'archive');
  await assertPrivateCapability(quarantine, 'quarantine');
  await assertPrivateCapability(journal, 'journal');

  return withNativeWriterLock(archive.root, async () => {
    // Verify the commit authority and all referenced segments before eligibility.
    await archive.verifyUnlocked();
    const manifest = await archive.loadManifest();
    if (!manifest || !Number.isSafeInteger(manifest.generation) || !Array.isArray(manifest.segments)) {
      throw new Error('manifest_quarantine_verified_manifest_required');
    }
    const referenced = new Set(manifest.segments.map(ref => ref && ref.file));
    if (referenced.has(sourceName)) throw new Error('manifest_quarantine_referenced_object_rejected');

    // Re-read the manifest immediately before publishing durable INTENT.
    const confirmed = await archive.loadManifest();
    if (!sameManifest(confirmed, manifest)) throw new Error('manifest_quarantine_generation_changed');
    const names = await archive.root.listAsync();
    if (!names.includes(sourceName)) throw new Error('manifest_quarantine_candidate_missing');

    const result = await quarantineCandidate({
      archive: archive.root, quarantine, journal, sourceName, quarantineName,
      manifestGeneration: manifest.generation, fault
    });

    const after = await archive.loadManifest();
    if (!sameManifest(after, manifest)) {
      // Never attempt a name-based rollback. Retain the quarantined object.
      return {
        status: 'manifest_changed_after_quarantine',
        generation: manifest.generation,
        quarantineName,
        journalStatus: result.status,
        cleanupEnabled: false
      };
    }
    const replayed = await replay({ archive: archive.root, quarantine, journal });
    return {
      status: replayed.status,
      generation: manifest.generation,
      quarantineName,
      cleanupEnabled: false
    };
  });
}


/**
 * Restore a quarantined object only while its original manifest generation
 * remains authoritative. The operation is collision-safe and journaled.
 * No deletion/reclamation is performed.
 */
async function restoreManifestQuarantined({ archive, quarantine, journal, fault }) {
  await assertPrivateCapability(archive && archive.root, 'archive');
  await assertPrivateCapability(quarantine, 'quarantine');
  await assertPrivateCapability(journal, 'journal');
  if (!archive || typeof archive.verifyUnlocked !== 'function' || typeof archive.loadManifest !== 'function') {
    throw new Error('manifest_restore_archive_required');
  }
  return withNativeWriterLock(archive.root, async () => {
    await archive.verifyUnlocked();
    const manifest = await archive.loadManifest();
    const state = await replay({ archive: archive.root, quarantine, journal });
    if (state.status !== 'moved' || !state.records?.[0]) {
      throw new Error('manifest_restore_requires_verified_moved_state');
    }
    if (manifest.generation !== state.records[0].manifestGeneration) {
      throw new Error('manifest_restore_generation_changed');
    }
    const sourceName = state.records[0].sourceName;
    if (manifest.segments.some(ref => ref && ref.file === sourceName)) {
      throw new Error('manifest_restore_target_now_referenced');
    }
    const result = await restoreQuarantined({
      archive: archive.root, quarantine, journal, fault
    });
    const after = await archive.loadManifest();
    if (JSON.stringify(after) !== JSON.stringify(manifest)) {
      return { status: 'manifest_changed_after_restore', cleanupEnabled: false };
    }
    return { status: result.status, generation: manifest.generation, cleanupEnabled: false };
  });
}

module.exports = { quarantineManifestUnreferenced, restoreManifestQuarantined, assertCandidateName };
