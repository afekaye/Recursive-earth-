test('native audit archive status and retrieval use only the retained descriptor and hash consumed bytes', () => {
  const f = openFixture();
  try {
    const missingPath = path.join(f.rootPath, 'nonexistent-audit-archive-path');
    const entry = {
      id: 'audit-native-descriptor-1',
      created_at: '2026-12-19T00:00:00.000Z',
      actor_id: null,
      actor_email: 'owner@test.invalid',
      event_type: 'NATIVE_AUDIT_DESCRIPTOR_TEST',
      severity: 'info',
      resource_type: 'test',
      outcome: 'recorded',
      resource_id: 'descriptor-only',
      details: 'descriptor-relative audit archive regression',
    } as never;
    const prepared = archiveOverflowAuditEntries(missingPath, [entry], {
      deferPublication: true,
      nativeDirectory: f.source,
    });
    assert.equal(prepared.ok, true, prepared.error);
    assert.ok(prepared.artifacts?.length);
    for (const artifact of prepared.artifacts || []) {
      publishNativeBackupFile(f.source, artifact.name, artifact.bytes);
    }