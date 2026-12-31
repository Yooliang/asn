import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProgress, issueState, mentionedIssues, olderVersions } from '../collector/lib.mjs';
import { heading, leftLabel, olderNote, progressNote } from '../public/progress-title.js';
import { createMilestone, FIRST, MILESTONE, MORE_ISSUES, MORE_MERGED } from '../collector/milestone.mjs';

const issue = (number, { labels = [], closers = [], title = `單 ${number}` } = {}) => ({
  number,
  title,
  labels: { nodes: labels.map((name) => ({ name })) },
  closedByPullRequestsReferences: { nodes: closers },
});
const pr = (n, title, over = {}) => ({ n, title, draft: false, stage: 'review', ...over });
const one = (it, { openPrs = [], mergedRefs = [] } = {}) => buildProgress({ issues: [it], done: 0, openPrs, mergedRefs }).items[0];

test('標題裡的單號：前後各種寫法都認得，號碼要整個對上，別的儲存庫不算', () => {
  assert.deepEqual(mentionedIssues('fix(#12): 甲（asn#34 第 2 步）'), [12, 34]);
  assert.deepEqual(mentionedIssues('#12/#34 乙（Refs #12）'), [12, 34]);
  assert.deepEqual(mentionedIssues('Yooliang/asn#56：丙，照 other/repo#78 的做法'), [56]);
  assert.deepEqual(mentionedIssues('沒有單號 #'), []);
  assert.equal(one(issue(12), { openPrs: [pr(900, '修 #123')] }).state, 'todo');
});

test('有開著的 PR：等審、檢查中、可以合併、撞主線都算審查中', () => {
  for (const stage of ['review', 'running', 'queued', 'ready', 'conflict', 'cancelled', 'empty']) {
    assert.deepEqual(one(issue(12), { openPrs: [pr(900, '修 #12', { stage })] }), { n: 12, title: '單 12', state: 'review', stage });
  }
});

test('有開著的 PR：草稿、檢查沒過、被退回算在做', () => {
  assert.deepEqual(one(issue(12), { openPrs: [pr(900, '修 #12', { draft: true })] }), { n: 12, title: '單 12', state: 'doing', stage: 'draft' });
  assert.equal(one(issue(12), { openPrs: [pr(900, '修 #12', { stage: 'failed' })] }).state, 'doing');
  assert.equal(one(issue(12), { openPrs: [pr(900, '修 #12', { stage: 'rejected' })] }).state, 'doing');
});

test('同一張單有好幾張開著的 PR：有一張在審就算審查中，並用那一張的階段', () => {
  const openPrs = [pr(901, '修 #12 第 2 步', { draft: true }), pr(900, '修 #12 第 1 步', { stage: 'ready' })];
  assert.deepEqual(one(issue(12), { openPrs }), { n: 12, title: '單 12', state: 'review', stage: 'ready' });
});

test('標題沒寫單號，但 GitHub 記著會關掉這張單，也對得到', () => {
  const closers = [{ number: 900, state: 'OPEN', isDraft: false }];
  assert.equal(one(issue(12, { closers }), { openPrs: [pr(900, '沒寫單號', { stage: 'failed' })] }).state, 'doing');
  assert.equal(one(issue(12, { closers })).state, 'review');
  assert.equal(one(issue(12, { closers: [{ number: 900, state: 'OPEN', isDraft: true }] })).state, 'doing');
  assert.equal(one(issue(12, { closers: [{ number: 900, state: 'MERGED', isDraft: false }] })).state, 'merged');
  assert.equal(one(issue(12, { closers: [{ number: 900, state: 'CLOSED', isDraft: false }] })).state, 'todo');
});

test('沒有開著的 PR：有合併過的算已合併，都沒有算排隊', () => {
  assert.equal(one(issue(12), { mergedRefs: [[800, [11, 12]]] }).state, 'merged');
  assert.equal(one(issue(12), { mergedRefs: [[800, [11]]] }).state, 'todo');
  assert.equal(one(issue(12), { openPrs: [pr(901, '續 #12', { draft: true })], mergedRefs: [[800, [12]]] }).state, 'doing');
});

test('標籤：先觀察、暫停蓋過已合併與排隊，但有開著的 PR 時看 PR；別的標籤不影響', () => {
  const merged = { open: [], merged: true };
  assert.equal(issueState({ ...merged, labels: ['狀態-先觀察'] }), 'watch');
  assert.equal(issueState({ ...merged, labels: ['狀態-暫停'] }), 'paused');
  assert.equal(issueState({ ...merged, labels: ['狀態-等驗收'] }), 'verify');
  assert.equal(issueState({ open: [], merged: false, labels: ['狀態-暫停'] }), 'paused');
  assert.equal(issueState({ open: [], merged: false, labels: ['地基'] }), 'todo');
  assert.equal(issueState({ open: [{ draft: false, stage: 'review' }], merged: true, labels: ['狀態-先觀察'] }), 'review');
  assert.equal(one(issue(12, { labels: ['狀態-先觀察'] })).state, 'watch');
});

test('送出去的只有單號、標題、狀態與 PR 階段', () => {
  const out = buildProgress({ issues: [{ ...issue(12, { title: 'fix(#12): 甲' }), author: 'x', body: 'y' }, issue(34)], done: 5, openPrs: [pr(900, '#12')], mergedRefs: [] });
  assert.deepEqual(out, { done: 5, items: [{ n: 34, title: '單 34', state: 'todo' }, { n: 12, title: '甲', state: 'review', stage: 'review' }] });
});


const MIN = 60_000;
const last = { hasNextPage: false, endCursor: null };
const more = (endCursor) => ({ hasNextPage: true, endCursor });
const mergedPr = (number, title, updatedAt) => ({ number, title, updatedAt });

function fake({ titles = { [MILESTONE]: '甲版' }, issues = [[issue(12)]], merged = [[mergedPr(800, '修 #12', '2026-01-02')]], fail = () => false, saved = null, versions = [] } = {}) {
  const asked = [];
  const stored = [];
  const errors = [];
  const pageOf = (pages, cursor) => {
    const i = Number(cursor ?? 0);
    return { pageInfo: i + 1 < pages.length ? more(String(i + 1)) : last, nodes: pages[i] };
  };
  const graphql = async (query, vars) => {
    asked.push(query);
    if (fail(query)) throw new Error('連不上');
    const milestone = { title: titles[asked.at(-1).match(/milestone\(number:(\d+)\)/)?.[1]], closed: { totalCount: 7 }, issues: pageOf(issues, vars.issues) };
    return { repository: { milestone, milestones: { nodes: versions }, pullRequests: pageOf(merged, vars.merged) } };
  };
  const read = createMilestone({ graphql, load: () => saved, save: (m) => stored.push(m), log: (_, msg) => errors.push(msg) });
  return { read, asked, stored, errors };
}

test('里程碑：5 分鐘內不重讀，滿 5 分鐘才再讀一次', async () => {
  const { read, asked } = fake();
  const first = await read(0);
  assert.equal(await read(4 * MIN), first);
  assert.deepEqual(asked, [FIRST]);
  assert.equal((await read(5 * MIN)).at, 5 * MIN);
  assert.equal(asked.length, 2);
});

test('里程碑：讀不到就沿用上次的資料與上次的時間，也不會每分鐘一直重試', async () => {
  let down = false;
  const { read, asked, errors } = fake({ fail: () => down });
  const good = await read(0);
  assert.equal(good.done, 7);
  down = true;
  assert.equal(await read(5 * MIN), good);
  assert.equal(await read(6 * MIN), good);
  assert.equal(asked.length, 2);
  assert.equal(errors.length, 1);
});

test('里程碑：一開始就讀不到，回空的，不會變成 0 張', async () => {
  const { read } = fake({ fail: () => true });
  assert.equal(await read(0), null);
});

test('里程碑：超過一頁的單會讀完，重複的只算一次', async () => {
  const { read, asked } = fake({ issues: [[issue(12), issue(13)], [issue(13), issue(14)]] });
  assert.deepEqual((await read(0)).issues.map((i) => i.number), [12, 13, 14]);
  assert.deepEqual(asked, [FIRST, MORE_ISSUES]);
});

test('里程碑：已合併的 PR 第一次讀到底，之後只讀到上次看過的地方', async () => {
  const merged = [[mergedPr(803, '丙 #14', '2026-01-04')], [mergedPr(802, '乙 #13', '2026-01-03')], [mergedPr(801, '甲', '2026-01-02')]];
  const fresh = fake({ merged });
  assert.deepEqual((await fresh.read(0)).merged, [[803, [14]], [802, [13]]]);
  assert.deepEqual(fresh.asked, [FIRST, MORE_MERGED, MORE_MERGED]);
  assert.equal(fresh.stored[0].through, '2026-01-04');

  const again = fake({ merged, saved: { through: '2026-01-03', prs: [[700, [12]], [803, [99]]] } });
  assert.deepEqual((await again.read(0)).merged, [[700, [12]], [803, [14]], [802, [13]]]);
  assert.deepEqual(again.asked, [FIRST, MORE_MERGED]);
});

test('進度資料帶著標題；沒有標題就不寫這個欄位', () => {
  assert.equal(buildProgress({ title: '甲版', issues: [], done: 0, openPrs: [], mergedRefs: [] }).title, '甲版');
  assert.equal('title' in buildProgress({ issues: [], done: 0, openPrs: [], mergedRefs: [] }), false);
  assert.equal('title' in buildProgress({ title: '', issues: [], done: 0, openPrs: [], mergedRefs: [] }), false);
});

test('里程碑：讀回的標題是設定的那個里程碑自己的標題', async () => {
  const { read } = fake({ titles: { [MILESTONE]: '乙版', 1: '丙版' } });
  assert.equal((await read(0)).title, '乙版');
});

test('里程碑：目前設定的編號要對到 GitHub 上的 0.5，編號與標題不一致就紅', async () => {
  const { read } = fake({ titles: { 102: '0.4', 100: '0.5' } });
  assert.equal(MILESTONE, 100);
  assert.equal((await read(0)).title, '0.5');
});

test('里程碑：讀不到時記錄用最後讀到的標題，沒讀過就用編號，不寫死版號', async () => {
  const cold = fake({ fail: () => true });
  await cold.read(0);
  assert.match(cold.errors[0], new RegExp(`^里程碑 ${MILESTONE} 進度讀不到`));
  let down = false;
  const warm = fake({ fail: () => down });
  await warm.read(0);
  down = true;
  await warm.read(5 * MIN);
  assert.match(warm.errors[0], /^甲版 進度讀不到/);
});

test('畫面標題、張數字樣、記錄全由資料標題決定', () => {
  assert.equal(heading('甲版'), '甲版 進度');
  assert.equal(heading('乙版'), '乙版 進度');
  assert.equal(leftLabel('甲版'), '張 甲版 議題');
  assert.equal(leftLabel('乙版'), '張 乙版 議題');
});

test('舊資料沒有標題：標題只寫進度，不出現任何版號，並提示資料較舊', () => {
  assert.equal(heading(''), '進度');
  assert.equal(heading(undefined), '進度');
  assert.equal(leftLabel(''), '張議題');
  const clock = () => '12:00';
  const note = progressNote({ title: '', stale: false, at: 1, percent: '議題做完 50%', clock });
  assert.equal(note, '收集程式較舊');
  assert.equal(progressNote({ title: '甲版', stale: false, at: 1, percent: '議題做完 50%', clock }), '議題做完 50%');
  assert.equal(progressNote({ title: '甲版', stale: true, at: 1, percent: '', clock }), '資料停在 12:00');
  for (const text of [heading(''), leftLabel(''), note]) assert.doesNotMatch(text, /\d+\.\d+/);
});

test('讀里程碑的查詢要同時要標題', () => {
  assert.match(FIRST, new RegExp(`milestone\\(number:${MILESTONE}\\)\\{title `));
});

const version = (title, n) => ({ title, issues: { totalCount: n } });

test('舊版還沒關的單：只列比現在舊的版本，新的在前；沒有單的、比較新的、不是版號的都不列', () => {
  const all = [version('0.10', 9), version('不佔版本', 108), version('0.6', 187), version('0.3', 2), version('0.5', 201), version('0.4', 36), version('0.2', 0), version('之後', 50)];
  assert.deepEqual(olderVersions('0.5', all), [{ version: '0.4', n: 36 }, { version: '0.3', n: 2 }]);
  assert.deepEqual(olderVersions('0.10', [version('0.9', 1), version('0.11', 1)]), [{ version: '0.9', n: 1 }]);
  assert.deepEqual(olderVersions('0.5', [version('0.4', 0)]), []);
  for (const title of ['之後', '', undefined]) assert.deepEqual(olderVersions(title, all), []);
});

test('舊版還沒關的單：跟著目前版本一起讀回、送出去；歸零就不送這個欄位', async () => {
  assert.match(FIRST, /milestones\(states:OPEN,first:100\)\{nodes\{title issues\(states:OPEN\)\{totalCount\}\}\}/);
  const titles = { [MILESTONE]: '0.5' };
  const got = await fake({ titles, versions: [version('0.4', 36), version('0.5', 201)] }).read(0);
  assert.deepEqual(got.older, [{ version: '0.4', n: 36 }]);
  assert.deepEqual(buildProgress({ ...got, openPrs: [], mergedRefs: [] }).older, got.older);
  const none = await fake({ titles, versions: [version('0.4', 0)] }).read(0);
  assert.equal('older' in buildProgress({ ...none, openPrs: [], mergedRefs: [] }), false);
});

test('換里程碑後重開：之前存下的紀錄不會帶出舊版的標題', async () => {
  const old = fake({ titles: { [MILESTONE]: '0.4' } });
  await old.read(0);
  assert.equal(JSON.stringify(old.stored).includes('0.4'), false);
  assert.equal((await fake({ titles: { [MILESTONE]: '0.5' }, saved: old.stored[0] }).read(0)).title, '0.5');
});

test('畫面小字：舊版各剩幾張；沒有就是空的，不佔位置', () => {
  assert.equal(olderNote([{ version: '0.4', n: 36 }]), '0.4 還剩 36 張');
  assert.equal(olderNote([{ version: '0.4', n: 36 }, { version: '0.3', n: 2 }]), '0.4 還剩 36 張、0.3 還剩 2 張');
  assert.equal(olderNote([]), '');
});
