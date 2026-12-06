import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAppStateDesktopProjectionV1,
  validateAppStateDesktopProjectionV1,
} from '../server/appStateDesktopPreferencesV1.ts';

const preferences = {
  theme: 'sovereign-obsidian',
  pinned_app_ids: ['app:overview', 'app:quantum'],
  desktop_shortcut_ids: ['app:overview', 'app:game_sector', 'app:recoin_economy'],
  recent_app_ids: ['app:overview'],
  favorite_app_ids: ['app:quantum'],
  compact_dock: false,
  show_desktop_clock_widget: true,
  updated_at: '2026-12-06T00:00:00.000Z',
};

test('desktop preferences project by opaque stable user ID and round-trip validation', () => {
  const result = buildAppStateDesktopProjectionV1({
    desktop_preferences: { 'user-opaque-01': preferences },
  });
  assert.deepEqual(result.domains.desktop_preferences?.['user-opaque-01'], preferences);
  assert.equal(validateAppStateDesktopProjectionV1(result)?.source_sha256, result.source_sha256);
});

test('desktop projection rejects identity, session and other application domains', () => {
  assert.throws(() => buildAppStateDesktopProjectionV1({ users: [] }), /Only desktop_preferences/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'owner@example.test': preferences,
  } }), /user reference/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, session_token: 'secret' },
  } }), /Unknown desktop preference field/);
});

test('desktop projection validates themes, flags, timestamps and bounded unique app IDs', () => {
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, theme: 'custom-untrusted' },
  } }), /theme/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, compact_dock: 'false' },
  } }), /display flags/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, updated_at: 'yesterday' },
  } }), /updated_at/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, pinned_app_ids: ['app:overview', 'app:overview'] },
  } }), /Duplicate/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, desktop_shortcut_ids: Array(33).fill('app:overview') },
  } }), /collection/);
});

test('desktop projection rejects malformed user references and contact-bearing app IDs', () => {
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'bad user id': preferences,
  } }), /user reference/);
  assert.throws(() => buildAppStateDesktopProjectionV1({ desktop_preferences: {
    'user-01': { ...preferences, favorite_app_ids: ['owner@example.test'] },
  } }), /favorite_app_ids/);
});

test('desktop projection detects tampered envelopes and rejects unknown serialized fields', () => {
  const result = buildAppStateDesktopProjectionV1({
    desktop_preferences: { 'user-opaque-01': preferences },
  });
  const tampered = {
    ...result,
    domains: { desktop_preferences: {
      'user-opaque-01': { ...preferences, theme: 'afekaye-amber' },
    } },
  };
  assert.equal(validateAppStateDesktopProjectionV1(tampered), null);
  assert.equal(validateAppStateDesktopProjectionV1({
    ...result,
    domains: { ...result.domains, credentials: {} },
  }), null);
  assert.equal(validateAppStateDesktopProjectionV1({
    ...result,
    unexpected: 'ignored-field',
  }), null);
});
