import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { text } from 'node:stream/consumers';

// Use the ZIP reader already provided by the locked vsce build tool.
const require = createRequire(import.meta.url);
const { openPromise } = createRequire(require.resolve('@vscode/vsce'))('yauzl');
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const archive = await openPromise(`${manifest.name}-${manifest.version}.vsix`);
const repository = manifest.repository.url;
let verified = false;
let translation;
const entries = new Set();

try {
  for await (const entry of archive.eachEntry()) {
    entries.add(entry.fileName);
    if (entry.fileName === 'extension/README.zh-CN.md') {
      translation = await text(await archive.openReadStreamPromise(entry));
    }
    if (entry.fileName.toLowerCase() !== 'extension/readme.md') continue;
    const readme = await text(await archive.openReadStreamPromise(entry));
    for (const [kind, path] of [
      ['raw', 'docs/images/statusbar.png'],
      ['blob', 'README.zh-CN.md'],
      ['blob', 'LICENSE'],
      ['blob', 'THIRD_PARTY_NOTICES.md'],
    ]) {
      assert.ok(readme.includes(`](${repository}/${kind}/main/${path})`), `Missing rewritten link to ${path}`);
    }
    for (const [, target] of readme.matchAll(/\]\(([^)]+)\)/g)) {
      assert.match(target, /^(?:https:\/\/|#)/, 'Packaged README has an unresolved relative link');
    }
    verified = true;
  }
} finally {
  archive.close();
}
assert.ok(verified, 'Packaged README is missing');
assert.ok(translation, 'Packaged translation is missing');
for (const [, target] of translation.matchAll(/\]\(([^)]+)\)/g)) {
  if (/^(?:https:\/\/|#)/.test(target)) continue;
  assert.ok(entries.has('extension/' + target), `Translation links to a missing file: ${target}`);
}
console.log('Verified GitHub links in the packaged README (screenshot, translation, license and notices).');
