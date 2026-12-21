import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const sourcesIn = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? sourcesIn(path.join(dir, e.name)) : e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : []));

test('#5650 判斷「算數的包」的規則是一支沒有任何 import 的獨立檔，放在線上版的部署包裡', () => {
  const firebase = JSON.parse(read('firebase.json'));
  const fn = firebase.functions.find((f) => f.codebase === 'asn-console');
  assert.equal(fn.source, '.');
  for (const skipped of ['collector', 'collector/pack-rule.mjs', 'pack-rule.mjs']) assert.ok(!fn.ignore.includes(skipped), `部署包不能略過 ${skipped}`);
  assert.ok(fs.existsSync(path.join(root, 'collector', 'pack-rule.mjs')));
  assert.doesNotMatch(read('collector/pack-rule.mjs'), /^\s*(import\s|export\s.*\sfrom\s)/m);
});

test('#5650 線上版與收集程式只讀自己資料夾裡的檔：往外 import 一個，部署包就少一個', () => {
  const outside = [];
  for (const file of [...sourcesIn('collector'), ...sourcesIn('cloud')]) {
    for (const m of read(file).matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.resolve(root, path.dirname(file), m[1]);
      if (path.relative(root, target).startsWith('..')) outside.push(`${file} → ${m[1]}`);
    }
  }
  assert.deepEqual(outside, []);
});
