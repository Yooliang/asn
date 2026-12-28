import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OVERVIEW } from '../collector/queries.mjs';
import { NO_VERSION, perVersion, prList } from '../public/versions.js';
import { cloudWorld } from '../test-helpers/cloud-world.mjs';
import { pr } from '../test-helpers/pack-world.mjs';

const TONIGHT = [
  ['0.4', 8646], ['0.4', 8645], ['0.4', 8644], ['0.4', 8634], ['0.4', 8631], ['0.4', 8623],
  [null, 8628], [null, 8627],
  ['0.5', 7107, 6355], ['0.5', 7098, 7084], ['0.5', 7060, 7058], ['不佔版本', 7026, 6976],
];
const DRAFTS = [['0.9', 6745], ['0.7', 6742], ['0.6', 6741]];
const node = ([title, n, base], over = {}) => pr(n, {
  head: String(n).repeat(10), label: null, milestone: title && { title },
  ...(base ? { baseRefName: `work/${base}`, baseRef: { associatedPullRequests: { nodes: [{ number: base }] } } } : {}), ...over,
});

const OLDER = [['0.5', 6764], ['0.5', 6758], ['之後', 6227], ['不佔版本', 6355]].map(([title, number]) => ({ number, milestone: { title } }));

async function board(nodes, older = []) {
  const c = cloudWorld({ prs: nodes, older });
  assert.equal(await c.boot()(), 'done');
  return c.db.data.get('console');
}

test('2026-12-28 晚上那一批：依版本分開列、各算各的，數字由小到大，沒標版本的放最後，一張都不少', async () => {
  const { prs } = await board([...DRAFTS.map((x) => node(x, { isDraft: true })), ...TONIGHT.map((x) => node(x))]);
  const { note, groups } = prList(prs);
  assert.equal(note, '12 張正式，3 張草稿');
  assert.deepEqual(groups.map((g) => [g.name, g.note]), [
    ['0.4', '6 張正式，可以合併 6 張'],
    ['0.5', '3 張正式，可以合併 0 張'],
    ['0.6', '0 張正式，1 張草稿，可以合併 0 張'],
    ['0.7', '0 張正式，1 張草稿，可以合併 0 張'],
    ['0.9', '0 張正式，1 張草稿，可以合併 0 張'],
    ['不佔版本', '1 張正式，可以合併 0 張'],
    [NO_VERSION, '2 張正式，可以合併 2 張'],
  ]);
  assert.deepEqual(groups.at(-1).prs.map((p) => p.n), [8628, 8627]);
  assert.equal(groups.flatMap((g) => g.prs).length, prs.length);
  assert.deepEqual(perVersion(prs, (p) => p.stage === 'ready'), [{ name: '0.4', n: 6 }, { name: NO_VERSION, n: 2 }]);
});

test('版本照數字排：0.10 在 0.9 後面，1.0 在更後面', () => {
  const names = prList(['1.0', '之後', '0.10', '', '0.9', '0.4.1'].map((version, n) => ({ n, version }))).groups.map((g) => g.name);
  assert.deepEqual(names, ['0.4.1', '0.9', '0.10', '1.0', '之後', NO_VERSION]);
});

test('收集程式還沒換新、資料裡沒有版本：照舊列成一份，不會全說成沒標版本', () => {
  const old = [{ n: 1, stage: 'ready' }, { n: 2, stage: 'review' }];
  assert.deepEqual(prList(old).groups.map((g) => [g.name, g.prs.length]), [['', 2]]);
  assert.deepEqual(perVersion(old, (p) => p.stage === 'ready'), [{ name: '', n: 1 }]);
  assert.deepEqual(prList([]).groups, []);
});

test('一次只讀得到 60 張：每一版各有幾張沒列出來都要說，整版都沒列到的也要有名字', async () => {
  assert.match(OVERVIEW, /pullRequests\(states:OPEN,first:60,[^)]*DESC\}\)\{nodes\{\s+number [^\n]*milestone\{title\}/);
  assert.match(OVERVIEW, /oldest:pullRequests\(states:OPEN,first:100,[^)]*ASC\}\)\{nodes\{number milestone\{title\}\}\}/);
  const { prs, older } = await board(TONIGHT.map((x) => node(x)), OLDER);
  const { note, groups } = prList(prs, older);
  assert.equal(note, '12 張正式，0 張草稿，另有 4 張比較舊的沒列');
  assert.deepEqual(groups.map((g) => [g.name, g.note]), [
    ['0.4', '6 張正式，可以合併 6 張'],
    ['0.5', '3 張正式，可以合併 0 張，另有 2 張比較舊的沒列'],
    ['不佔版本', '1 張正式，可以合併 0 張，另有 1 張比較舊的沒列'],
    ['之後', '0 張正式，可以合併 0 張，另有 1 張比較舊的沒列'],
    [NO_VERSION, '2 張正式，可以合併 2 張'],
  ]);
  assert.deepEqual((await board(TONIGHT.map((x) => node(x)))).older ?? [], []);
});

test('同一版裡：正式的在草稿前面，再照看板的順序，新的在前；傳進來的清單不會被改到', () => {
  const list = Object.freeze([[1, 'review'], [2, 'ready', true], [3, 'ready'], [4, 'ready'], [5, 'failed']].map(([n, stage, draft = false]) => ({ n, stage, draft, version: '0.4' })));
  assert.deepEqual(prList(list).groups[0].prs.map((p) => p.n), [4, 3, 5, 1, 2]);
});

test('看板真的用分好的版本畫：清單、上面三格都各算各的', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /const \{ note, groups \} = prList\(prs, older\);/);
  assert.match(app, /\.\.\.g\.prs\.map\(prRow\)/);
  for (const name of ['failed', 'rejected', 'ready']) assert.match(app, new RegExp(`const ${name} = perVersion\\(d\\.prs,`));
  assert.match(app, /older: \[drawPrs\]/);
});
