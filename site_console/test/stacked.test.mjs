import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPr } from '../collector/lib.mjs';
import { OVERVIEW } from '../collector/queries.mjs';
import { GATES, gateOf, ORDER } from '../public/gates.js';
import { cloudWorld } from '../test-helpers/cloud-world.mjs';
import { pass, pr } from '../test-helpers/pack-world.mjs';

const MAINLINE = [8646, 8645, 8644, 8634, 8631, 8628, 8627, 8623];
const STACKED = [
  [7107, 'oyster/6339-roster-source', 6355],
  [7098, 'oyster/6357-send-file', 7084],
  [7060, 'oyster/6998-grok-picker', 7058],
  [7058, 'oyster/6999-pi-picker', 7055],
  [7055, 'oyster/6997-gemini-picker', 7052],
  [7053, 'oyster/6995-remote-claude', 7049],
  [7052, 'oyster/6995-remote-picker', 7051],
  [7051, 'oyster/6995-remote-claude', 7049],
  [7026, 'claude/project-thread-5mghfy-6873', 6976],
];
const HEADS = new Map([...MAINLINE, ...STACKED.map(([n]) => n)].map((n) => [n, String(n).repeat(10)]));
const on = (...numbers) => ({ associatedPullRequests: { nodes: numbers.map((number) => ({ number })) } });
const one = (n, over = {}) => pr(n, { head: HEADS.get(n), label: null, baseRef: on(), ...over });
const stacked = (n, over = {}) => {
  const [, baseRefName, base] = STACKED.find(([x]) => x === n);
  return one(n, { baseRefName, baseRef: on(base), ...over });
};
const show = (node) => gateOf(buildPr(node));

test('2026-12-28 晚上看板寫 17 張可以合併：疊在別張上的 9 張改成「等底單」，附底下那張的編號', async () => {
  const c = cloudWorld({ prs: [...MAINLINE.map((n) => one(n)), ...STACKED.map(([n]) => stacked(n))] });
  assert.equal(await c.boot()(), 'done');
  const { prs } = c.db.data.get('console');
  assert.deepEqual(prs.filter((p) => p.stage === 'ready').map((p) => p.n), MAINLINE);
  const waiting = prs.filter((p) => p.stage === 'stacked').map((p) => [p.n, gateOf(p).word, gateOf(p).under]);
  assert.deepEqual(waiting, STACKED.map(([n, , base]) => [n, '等底單', `#${base}`]));
});

test('查詢有問每張要合進哪裡、那個分支是哪一張開著的 PR', () => {
  assert.match(OVERVIEW, /mergeable baseRefName baseRef\{associatedPullRequests\(states:OPEN,first:1\)\{nodes\{number\}\}\}/);
});

test('合進主線的、底下那張已經不在的，照舊寫「可以合併」，不帶編號', () => {
  for (const node of [one(8646), one(8646, { baseRef: on(6976) }), stacked(7051, { baseRef: on() }), stacked(7051, { baseRef: null })]) {
    assert.deepEqual(show(node), { state: 'go', word: '可以合併', under: '' });
    assert.equal('under' in buildPr(node), false);
  }
});

test('疊在別張上、自己還沒好的，照舊說自己缺什麼', () => {
  const red = [['ASN Node 測試', 'node-test', 'FAILURE']];
  const words = [{ checks: red }, { mergeable: 'CONFLICTING' }, { comments: [pass(HEADS.get(7051), 'asn甲', 1)] }, { isDraft: true }].map((over) => show(stacked(7051, over)));
  assert.deepEqual(words.map((w) => w.word), ['要修', '撞主線', '等審查', '等轉正式']);
  assert.ok(words.every((w) => w.under === ''));
});

test('看板的每一種狀態都有字、都有排序；「等底單」排在要動手的後面，張數只數「可以合併」', () => {
  assert.deepEqual([...ORDER].sort(), Object.keys(GATES).sort());
  assert.ok(ORDER.indexOf('stacked') > ORDER.indexOf('review'));
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /const ready = perVersion\(d\.prs, \(p\) => p\.stage === 'ready'\)/);
  assert.match(app, /const \{ state, word, under \} = gateOf\(p\)/);
  assert.match(app, /word, under \? h\('small', \{\}, under\) : null/);
});
