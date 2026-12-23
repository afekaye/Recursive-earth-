import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from '../server/receiptArchive/nativeCapability.ts';
import {
  NativeJournaledDeletion,
  NativeJournaledDeletionError,
} from '../server/receiptArchive/nativeJournaledDeletion.ts';

interface FakeFileRecord {
  bytes: Buffer;
  metadata: NativeReceiptEntryMetadata;
}

class FakeDirectory {
  readonly entries = new Map<string, FakeFileRecord>();
  locked = false;
  private nextInode = 10n;
  private tick = 1n;

  add(name: string, bytes: Buffer): void {
    const inode = this.nextInode++;
    this.entries.set(name, {
      bytes: Buffer.from(bytes),
      metadata: this.metadata(name, inode, bytes.length),
    });
  }

  processExit(): void { this.locked = false; }

  private metadata(name: string, inode: bigint, size: number): NativeReceiptEntryMetadata {
    return {
      identityVersion: 3,
      name,
      type: 'file',
      dev: 1,
      ino: Number(inode),
      size,
      dev64: 1n,
      ino64: inode,
      size64: BigInt(size),
      mode: 0o100600,
      mtimeMs: 1,
      ctimeMs: Number(this.tick),
      mtimeSec: 0,
      mtimeNsec: 1,
      ctimeSec: 0,
      ctimeNsec: Number(this.tick),
      mtimeSec64: 0n,
      ctimeSec64: 0n,
    };
  }

  private wrap(record: FakeFileRecord): NativeReceiptFileCapability {
    const owner = this;
    let readOffset = 0;
    const file = {
      assertIdentity(expected: NativeReceiptEntryMetadata) {
        assert.equal(record.metadata.dev64, expected.dev64);
        assert.equal(record.metadata.ino64, expected.ino64);
        assert.equal(record.metadata.size64, expected.size64);
        assert.equal(record.metadata.mtimeSec64, expected.mtimeSec64);
        assert.equal(record.metadata.mtimeNsec, expected.mtimeNsec);
        assert.equal(record.metadata.ctimeSec64, expected.ctimeSec64);
        assert.equal(record.metadata.ctimeNsec, expected.ctimeNsec);
      },
      read(maxBytes: number) {
        const chunk = Buffer.from(record.bytes.subarray(readOffset, readOffset + maxBytes));
        readOffset += chunk.length;
        return chunk;
      },
      assertUnchanged() { assert.ok(record.bytes); },
      write(bytes: Buffer) {
        record.bytes = Buffer.concat([record.bytes, bytes]);
        record.metadata.size = record.bytes.length;
        record.metadata.size64 = BigInt(record.bytes.length);
        return bytes.length;
      },
      sync() {},
      close() {},
      async readAsync(maxBytes: number) { return this.read(maxBytes); },
      async writeAsync(bytes: Buffer) { return this.write(bytes); },
      async syncAsync() {},
      async closeAsync() {},
      _record: record,
      _owner: owner,
    };
    return file as unknown as NativeReceiptFileCapability;
  }

  asCapability(): NativeReceiptDirectoryCapability {
    const self = this;
    const directory = {
      assertPrivate() {},
      lockExclusive() {
        if (self.locked) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        self.locked = true;
      },
      assertLocked() { assert.equal(self.locked, true); },
      unlock() { assert.equal(self.locked, true); self.locked = false; },
      listEntries() { return [...self.entries.values()].map(item => ({ ...item.metadata })); },
      openRead(name: string) {
        const record = self.entries.get(name);
        if (!record) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return self.wrap(record);
      },
      assertEntryIdentity(name: string, pinned: NativeReceiptFileCapability) {
        const record = self.entries.get(name);
        if (!record || (pinned as unknown as { _record: FakeFileRecord })._record !== record) {
          throw Object.assign(new Error('stale'), { code: 'ESTALE' });
        }
      },
      createExclusive(name: string) {
        if (self.entries.has(name)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
        self.add(name, Buffer.alloc(0));
        return self.wrap(self.entries.get(name)!);
      },
      publish(stage: string, target: string, noReplace: boolean) {
        if (noReplace && self.entries.has(target)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
        const record = self.entries.get(stage);
        if (!record) throw Object.assign(new Error('stage missing'), { code: 'ENOENT' });
        self.entries.delete(stage);
        record.metadata.name = target;
        self.entries.set(target, record);
      },
      movePinnedToTombstone(name: string, tombstone: string, pinned: NativeReceiptFileCapability) {
        assert.equal(self.locked, true);
        const record = self.entries.get(name);
        if (!record || (pinned as unknown as { _record: FakeFileRecord })._record !== record) return 'stale';
        if (self.entries.has(tombstone)) return 'uncertain';
        self.entries.delete(name);
        self.tick++;
        record.metadata.name = tombstone;
        record.metadata.ctimeSec64 = self.tick / 1_000_000_000n;
        record.metadata.ctimeNsec = Number(self.tick % 1_000_000_000n);
        record.metadata.ctimeMs = Number(self.tick);
        self.entries.set(tombstone, record);
        return 'moved';
      },
      unlinkPinnedTombstone(name: string, pinned: NativeReceiptFileCapability) {
        assert.equal(self.locked, true);
        const record = self.entries.get(name);
        if (!record) return 'absent';
        if ((pinned as unknown as { _record: FakeFileRecord })._record !== record) return 'stale';
        self.entries.delete(name);
        return 'removed';
      },
      unlinkPinned(name: string, pinned: NativeReceiptFileCapability) {
        const record = self.entries.get(name);
        if (!record) return 'absent';
        if ((pinned as unknown as { _record: FakeFileRecord })._record !== record) return 'stale';
        self.entries.delete(name);
        return 'removed';
      },
      sync() {},
    };
    return directory as unknown as NativeReceiptDirectoryCapability;
  }
}

for (const phase of ['after_intent_durable', 'after_tombstone_moved', 'after_receipt_durable'] as const) {
  test(`fresh-process recovery completes deletion after crash at ${phase}`, () => {
    const fs = new FakeDirectory();
    fs.add('target.bin', Buffer.from('preserve exact bytes'));
    const first = new NativeJournaledDeletion(fs.asCapability(), current => {
      if (current === phase) throw new Error('simulated process crash');
    });
    assert.throws(() => first.remove('target.bin'), /simulated process crash/);
    fs.processExit();

    const second = new NativeJournaledDeletion(fs.asCapability());
    second.recover();
    assert.equal(fs.entries.has('target.bin'), false);
    assert.equal([...fs.entries.keys()].some(name => name.startsWith('.re-tombstone-')), false);
    assert.equal([...fs.entries.keys()].some(name => name.startsWith('.re-delete-intent-')), false);
    assert.equal(fs.locked, false);
  });
}

test('fresh-process recovery preserves ambiguous deletion after unlink-before-receipt crash', () => {
  const fs = new FakeDirectory();
  fs.add('target.bin', Buffer.from('do not infer success from absence'));
  const first = new NativeJournaledDeletion(fs.asCapability(), phase => {
    if (phase === 'after_tombstone_unlinked') throw new Error('simulated process crash');
  });
  assert.throws(() => first.remove('target.bin'), /simulated process crash/);
  fs.processExit();

  const second = new NativeJournaledDeletion(fs.asCapability());
  assert.throws(() => second.recover(), (error: unknown) =>
    error instanceof NativeJournaledDeletionError && error.code === 'UNCERTAIN');
  assert.equal([...fs.entries.keys()].some(name => name.startsWith('.re-delete-intent-')), true);
  assert.equal(fs.locked, true, 'uncertain recovery retains the transaction fence');
});

test('journal-unlink-before-directory-sync failpoint leaves the durable receipt for restart inventory', () => {
  const fs = new FakeDirectory();
  fs.add('target.bin', Buffer.from('receipt survives journal removal'));
  const first = new NativeJournaledDeletion(fs.asCapability(), phase => {
    if (phase === 'after_intent_unlinked_before_sync') throw new Error('simulated process crash');
  });
  assert.throws(() => first.remove('target.bin'), /simulated process crash/);
  fs.processExit();

  const second = new NativeJournaledDeletion(fs.asCapability());
  second.recover();
  assert.equal(fs.entries.has('target.bin'), false);
  assert.equal([...fs.entries.keys()].some(name => name.startsWith('.re-delete-intent-')), false);
  assert.equal([...fs.entries.keys()].some(name => name.startsWith('.re-delete-receipt-')), true,
    'the receipt is retained when a crash occurs after journal unlink');
});
