// The estate's shared foundation, vendored verbatim: every file vendor/fall-kit-core/FALL-KIT-CORE.json pins is present
// and hashes to its pin. Re-vendor with fall-kit's core/tools/vendor-into.mjs; never edit a vendored file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const DIR = new URL('../vendor/fall-kit-core/', import.meta.url);
const pins = JSON.parse(readFileSync(new URL('FALL-KIT-CORE.json', DIR), 'utf8'));

test('the foundation is the one fall-kit pinned, byte for byte', () => {
  assert.match(pins.commit, /^[0-9a-f]{40}$/);
  assert.ok(Object.keys(pins.files).length >= 10);
  for (const [f, sha] of Object.entries(pins.files)) assert.equal(createHash('sha256').update(readFileSync(new URL(f, DIR))).digest('hex'), sha, f);
});
