import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'readlyst-settings-'));
const { mergeSettings, saveSettings, SECRET_MASK } = await import('../server/settings.ts');

test('a saved secret survives an unrelated change and a masked resubmit', () => {
  saveSettings({ prowlarr: { url: 'http://box:9696', apiKey: 'real-key' } });
  // Changing only a different field, with the key sent back masked, keeps the key.
  const after = mergeSettings({ prowlarr: { apiKey: SECRET_MASK } });
  assert.equal(after.prowlarr.apiKey, 'real-key');
});

test('changing a service address clears a secret that was not re-entered', () => {
  saveSettings({ prowlarr: { url: 'http://box:9696', apiKey: 'real-key' } });
  // Point it elsewhere without supplying the key: it must not travel to the new host.
  const moved = mergeSettings({ prowlarr: { url: 'http://attacker.example' } });
  assert.equal(moved.prowlarr.apiKey, '');
  // Same when the key is sent back masked ("keep what you have").
  const masked = mergeSettings({ prowlarr: { url: 'http://attacker.example', apiKey: SECRET_MASK } });
  assert.equal(masked.prowlarr.apiKey, '');
});

test('a fresh secret given alongside a new address is kept', () => {
  saveSettings({ qbittorrent: { url: 'http://box:8080', password: 'old-pass' } });
  const moved = mergeSettings({ qbittorrent: { url: 'http://newbox:8080', password: 'new-pass' } });
  assert.equal(moved.qbittorrent.password, 'new-pass');
});

test('the address-change guard covers every service that carries both a URL and a secret', () => {
  for (const [group, url, secret, value] of [
    ['bookorbit', 'url', 'apiKey', 'bo-key'],
    ['sabnzbd', 'url', 'apiKey', 'sab-key'],
    ['ntfy', 'url', 'token', 'ntfy-token'],
  ] as const) {
    saveSettings({ [group]: { [url]: 'http://box', [secret]: value } });
    const moved = mergeSettings({ [group]: { [url]: 'http://elsewhere' } });
    assert.equal((moved as unknown as Record<string, Record<string, unknown>>)[group]![secret], '', group);
  }
});
