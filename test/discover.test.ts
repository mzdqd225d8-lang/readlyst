import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'readlyst-discover-'));
const { shorten } = await import('../server/discover.ts');

test('a long description ends at a sentence, or at a word when there is none nearby', () => {
  assert.equal(shorten('Short.\n\nAnd sweet.'), 'Short. And sweet.');
  assert.equal(shorten(`${'a'.repeat(30)} ends here. ${'more words '.repeat(9)}`, 60), `${'a'.repeat(30)} ends here.`);
  const cut = shorten('word, '.repeat(40), 60);
  assert.ok(cut.endsWith('word…') && cut.length <= 61, cut);
});
