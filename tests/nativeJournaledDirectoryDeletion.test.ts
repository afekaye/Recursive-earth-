import test from 'node:test';
import assert from 'node:assert/strict';
import type { NativeReceiptDirectoryCapability, NativeReceiptEntryMetadata, NativeReceiptFileCapability } from '../server/receiptArchive/nativeCapability.ts';
import { NativeJournaledDirectoryDeletion, NativeJournaledDirectoryDeletionError } from '../server/receiptArchive/nativeJournaledDirectoryDeletion.ts';

type NodeRecord = { metadata: NativeReceiptEntryMetadata; bytes?: Buffer; children?: Map<string, NodeRecord> };
class FakeTree {
  readonly root = this.directory('root', 1n);
  locked = false;
  private next = 2n;
  private tick = 1;
  private directory(name: string, ino: bigint): NodeRecord {
    return { metadata: this.meta(name, ino, 'directory'), children: new Map() };
  }
  private meta(name: string, ino: bigint, type: 'directory'|'file', size=0): NativeReceiptEntryMetadata {
    return { identityVersion:3,name,type,dev:1,ino:Number(ino),size,dev64:1n,ino64:ino,size64:BigInt(size),
      mode:type==='directory'?0o40700:0o100600,mtimeMs:1,ctimeMs:this.tick,mtimeSec:0,mtimeNsec:1,
      ctimeSec:0,ctimeNsec:this.tick,mtimeSec64:0n,ctimeSec64:0n };
  }
  addDirectory(name:string): void { this.root.children!.set(name,this.directory(name,this.next++)); }
  addFile(parent:NodeRecord,name:string,bytes:Buffer):void {
    const record:NodeRecord={metadata:this.meta(name,this.next++,'file',bytes.length),bytes:Buffer.from(bytes)};
    parent.children!.set(name,record);
  }
  cap(node:NodeRecord,isRoot=false):NativeReceiptDirectoryCapability {
    const tree=this;
    const find=(name:string)=>node.children!.get(name);
    const fileCap=(record:NodeRecord):NativeReceiptFileCapability=>{
      let offset=0;
      const capability={assertIdentity(expected){assert.equal(record.metadata.ino64,expected.ino64);},
        read(max){const b=Buffer.from(record.bytes!.subarray(offset,offset+max));offset+=b.length;return b;},
        assertUnchanged(){},write(bytes){record.bytes=Buffer.concat([record.bytes!,bytes]);return bytes.length;},
        sync(){},close(){},async readAsync(max){return this.read(max);},async writeAsync(b){return this.write(b);},
        async syncAsync(){},async closeAsync(){}} as NativeReceiptFileCapability;
      fileCapRef.set(capability as object,record);
      return capability;
    };
    const api:any={
      assertPrivate(){},lockExclusive(){if(tree.locked)throw Error('busy');tree.locked=true;},
      assertLocked(){assert.equal(tree.locked,true);},unlock(){tree.locked=false;},
      assertIdentity(expected:NativeReceiptEntryMetadata){assert.equal(node.metadata.ino64,expected.ino64);},
      assertChildIdentity(name:string,child:any){assert.equal(find(name),child._node);},
      listEntries(){return [...node.children!.values()].map(x=>({...x.metadata}));},
      openChild(name:string){const child=find(name);if(!child)throw Object.assign(Error('missing'),{code:'ENOENT'});const c=tree.cap(child);(c as any)._node=child;return c;},
      openRead(name:string){const f=find(name);if(!f||!f.bytes)throw Object.assign(Error('missing'),{code:'ENOENT'});return fileCap(f);},
      assertEntryIdentity(name:string,pinned:any){if(find(name)!==fileCapRef.get(pinned))throw Object.assign(Error('stale'),{code:'ESTALE'});},
      createExclusive(name:string){if(find(name))throw Error('exists');const f:NodeRecord={metadata:tree.meta(name,tree.next++,'file'),bytes:Buffer.alloc(0)};node.children!.set(name,f);return fileCap(f);},
      publish(stage:string,target:string,noReplace:boolean){if(noReplace&&find(target))throw Error('exists');const f=find(stage);if(!f)throw Error('stage missing');node.children!.delete(stage);f.metadata.name=target;node.children!.set(target,f);},
      moveDirectoryToTombstone(name:string,tomb:string,pinned:any){const f=find(name);if(!f||f!==pinned._node||find(tomb))return 'stale';node.children!.delete(name);f.metadata.name=tomb;f.metadata.ctimeNsec=++tree.tick;node.children!.set(tomb,f);return 'moved';},
      rmdirPinnedTombstone(name:string,pinned:any){const f=find(name);if(!f)return 'absent';if(f!==pinned._node)return 'stale';if(f.children!.size)return 'stale';node.children!.delete(name);return 'removed';},
      unlinkPinned(name:string,pinned:any){const f=find(name);if(!f)return 'absent';node.children!.delete(name);return 'removed';},
      sync(){},
      close(){},
    };
    api.openChild=api.openChild.bind(api);
    return api as NativeReceiptDirectoryCapability;
  }
}
const fileCapRef=new WeakMap<object,object>();

for (const phase of ['after_intent_durable','after_directory_tombstoned','after_receipt_durable'] as const) {
  test(`fresh recovery completes directory deletion after ${phase}`,()=>{
    const tree=new FakeTree();tree.addDirectory('empty');
    const first=new NativeJournaledDirectoryDeletion(tree.cap(tree.root),current=>{if(current===phase)throw Error('crash');});
    assert.throws(()=>first.remove('empty'),/crash/);
    const second=new NativeJournaledDirectoryDeletion(tree.cap(tree.root));
    second.recover();
    assert.equal(tree.root.children!.has('empty'),false);
    assert.equal([...tree.root.children!.keys()].some(x=>x.startsWith('.re-tombstone-dir-')),false);
    assert.equal(tree.locked,false);
  });
}

test('non-empty directory tombstone is preserved and can be recovered after contents are handled',()=>{
  const tree=new FakeTree();tree.addDirectory('nonempty');
  const original=tree.root.children!.get('nonempty')!;
  tree.addFile(original,'keep.txt',Buffer.from('preserve'));
  const deletion=new NativeJournaledDirectoryDeletion(tree.cap(tree.root));
  assert.throws(()=>deletion.remove('nonempty'),(e:unknown)=>e instanceof NativeJournaledDirectoryDeletionError&&e.code==='UNCERTAIN');
  const tombstone=[...tree.root.children!.entries()].find(([name])=>name.startsWith('.re-tombstone-dir-'));
  assert.ok(tombstone);
  assert.equal(tombstone[1].children!.has('keep.txt'),true);
  tombstone[1].children!.delete('keep.txt');
  new NativeJournaledDirectoryDeletion(tree.cap(tree.root)).recover();
  assert.equal(tree.root.children!.has(tombstone[0]),false);
  assert.equal(tree.locked,false);
});
