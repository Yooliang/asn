import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const sourcesIn = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? sourcesIn(path.join(dir, e.name)) : e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : []));

const globToRegex = (glob) => {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
};

const ignores = (pattern, file) => {
  const clean = pattern.replace(/^\.?\//, '').replace(/\/+$/, '');
  const re = globToRegex(clean);
  const parts = file.split('/');
  const candidates = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  if (!clean.includes('/')) candidates.push(...parts);
  return candidates.some((p) => re.test(p));
};

const importSpecifiers = (code) => [
  ...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])(\.{1,2}\/[^'"`]+)\1/g),
].map((m) => m[2]);

test('#5650 判斷「算數的包」的規則是一支沒有任何 import 的獨立檔，放在線上版的部署包裡', () => {
  const firebase = JSON.parse(read('firebase.json'));
  const fn = firebase.functions.find((f) => f.codebase === 'asn-console');
  assert.equal(fn.source, '.');
  for (const pattern of fn.ignore) assert.ok(!ignores(pattern, 'collector/pack-rule.mjs'), `部署包不能略過規則檔：ignore 樣式 ${pattern} 會排除它`);
  assert.ok(fs.existsSync(path.join(root, 'collector', 'pack-rule.mjs')));
  assert.doesNotMatch(read('collector/pack-rule.mjs'), /^\s*(import\s|export\s.*\sfrom\s)/m);
});

test('#5650 線上版與收集程式只讀自己資料夾裡的檔：往外 import 一個，部署包就少一個', () => {
  const outside = [];
  for (const file of [...sourcesIn('collector'), ...sourcesIn('cloud')]) {
    for (const spec of importSpecifiers(read(file))) {
      const target = path.resolve(root, path.dirname(file), spec);
      if (path.relative(root, target).startsWith('..')) outside.push(`${file} → ${spec}`);
    }
  }
  assert.deepEqual(outside, []);
});

test('#5650 守門自己的探針：glob 寫法的 ignore 與 side-effect、反引號的 import 都擋得住', () => {
  const rule = 'collector/pack-rule.mjs';
  for (const bad of ['collector', 'collector/', 'collector/**', 'collector/*.mjs', '**/pack-rule.mjs', 'pack-rule.mjs', '**/*.mjs', '*.mjs', 'collector/pack-*.mjs', 'collector/pack-rule.mjs']) assert.ok(ignores(bad, rule), `${bad} 應該被判成會排除規則檔`);
  for (const ok of ['node_modules', '.git', 'state', 'public', 'scripts', 'test', 'test-helpers', '*.log', '.env*', 'collector/test/**']) assert.ok(!ignores(ok, rule), `${ok} 不該被判成會排除規則檔`);
  assert.deepEqual(importSpecifiers("import '../../release/x.mjs'"), ['../../release/x.mjs']);
  assert.deepEqual(importSpecifiers('import(`../../release/x.mjs`)'), ['../../release/x.mjs']);
  assert.deepEqual(importSpecifiers("import { a } from '../x.mjs'"), ['../x.mjs']);
  assert.deepEqual(importSpecifiers("await import('../x.mjs')"), ['../x.mjs']);
  assert.deepEqual(importSpecifiers("import fs from 'node:fs'"), []);
});
