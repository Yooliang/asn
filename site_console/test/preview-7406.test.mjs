import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGES, pick } from '../public/admin/pages.js';
import { localInput, timeOf } from '../public/admin/preview.js';

test('#7406 做得到發佈檢查的人才看得到「探索預覽」', () => {
  const names = (actions) => pick(PAGES, { actions }, '').menu.map((p) => p.name);
  assert.ok(names(['explore_check']).includes('探索預覽'));
  assert.ok(!names([]).includes('探索預覽'));
});

test('#7406 選的時間照這台電腦的時區；清掉或填壞就看現在', () => {
  const at = new Date(2026, 11, 31, 9, 30).getTime();
  assert.equal(localInput(at), '2026-12-31T09:30');
  assert.equal(timeOf(localInput(at), 5), at);
  assert.equal(timeOf('', 5), 5);
  assert.equal(timeOf('亂寫', 5), 5);
});

test('#7406 預覽只收同一個網站的訊息，也只放在自己的後台裡', () => {
  const frame = readFileSync(new URL('../preview/preview-main.mjs', import.meta.url), 'utf8');
  assert.match(frame, /e\.origin !== location\.origin \|\| e\.source !== window\.parent/);
  assert.doesNotMatch(frame, /postMessage\([^)]*'\*'/);
  assert.match(readFileSync(new URL('../firebase.json', import.meta.url), 'utf8'), /frame-src 'self'; frame-ancestors 'self'/);
});
