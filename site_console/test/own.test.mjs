import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNow } from '../collector/lib.mjs';
import { createOwn, numberMachines, placeOf } from '../collector/own.mjs';
import { githubJobs, ownMachines, ownNote, ownWaiting, verdictText } from '../public/machines.js';
import { cloudWorld, T0 } from '../test-helpers/cloud-world.mjs';
import { M0 } from '../test-helpers/pack-world.mjs';

const OWN = ['self-hosted', 'x'];
const job = (id, runner_name = '', labels = OWN) => ({ id, runner_name, labels });
const check = (id, state = 'run') => ({ id, state, name: `n${id}`, workflow: 'ASN Node 測試', startedAt: new Date(T0).toISOString() });
const run = (id, over = {}) => ({ id, name: 'ASN Node 測試', event: 'pull_request', status: 'in_progress', head_branch: 'pack/a', from: 'Yooliang/asn', head_sha: M0, created_at: new Date(T0).toISOString(), check_suite_node_id: `s${id}`, ...over });

function setup(jobsByRun, numbers) {
  const asked = [];
  const logs = [];
  const rest = async (method, route) => {
    const id = Number(route.match(/runs\/(\d+)\/jobs/)[1]);
    asked.push(id);
    const jobs = jobsByRun[id];
    if (jobs instanceof Error) throw jobs;
    return jobs ? { status: 200, data: { jobs } } : { status: 403, data: null };
  };
  return { asked, logs, own: createOwn({ rest, log: (level, msg) => logs.push(`${level} ${msg}`), numbers }) };
}
const look = async (own, runs, checks, now = T0) => Object.fromEntries(await own.look({ runs, checksBySuite: new Map(Object.entries(checks)), now }));

test('同一台機器上的檢查歸在同一台，GitHub 的不算進來', async () => {
  const { own } = setup({ 1: [job(11, 'host-a-1798186585-1553'), job(12, 'host-a-1798186690-3547'), job(13, 'host-b-1798186783-7185'), job(14, 'GitHub Actions 1000323065', ['windows-latest'])] });
  assert.deepEqual(await look(own, [run(1)], { s1: [check(11), check(12), check(13), check(14)] }), { 11: 1, 12: 1, 13: 2 });
});

test('合併包與發版的 PR、主線：都去問在哪一台', async () => {
  const { asked, own } = setup({ 1: [job(11, 'host-a-1-1')], 2: [job(21, 'host-a-1-2')], 3: [job(31, 'host-b-1-3')] });
  const runs = [run(1), run(2, { head_branch: 'release/sync-0.4.18' }), run(3, { event: 'push', head_branch: 'main' })];
  assert.deepEqual(await look(own, runs, { s1: [check(11)], s2: [check(21)], s3: [check(31)] }), { 11: 1, 21: 1, 31: 2 });
  assert.deepEqual(asked, [1, 2, 3]);
});

test('問過的不再問：只有新開始的檢查才再問那一組', async () => {
  const jobs = { 1: [job(11, 'host-a-1-1'), job(12)] };
  const { asked, own } = setup(jobs);
  const both = { s1: [check(11), check(12, 'queue')] };
  assert.deepEqual(await look(own, [run(1)], both), { 11: 1, 12: 0 });
  await look(own, [run(1)], both);
  assert.deepEqual(asked, [1]);
  jobs[1] = [job(11, 'host-a-1-1'), job(12, 'host-b-1-2')];
  assert.deepEqual(await look(own, [run(1)], { s1: [check(11), check(12)] }), { 11: 1, 12: 2 });
  assert.deepEqual(asked, [1, 1]);
});

test('一般 PR、外面儲存庫、沒有分支名的檢查不會多問，也不會標成自己的機器', async () => {
  const { asked, own } = setup({});
  const others = [run(1, { head_branch: 'fix/a' }), run(2, { event: 'push', head_branch: 'v1' }), run(3, { from: 'other/asn' }), run(4, { from: undefined }), run(5, { head_branch: null })];
  assert.deepEqual(await look(own, others, Object.fromEntries(others.map((r) => [r.check_suite_node_id, [check(r.id * 10)]]))), {});
  assert.deepEqual(asked, []);
});

test('讀不到在哪一台：檢查照列、標成還沒查到，寫進紀錄，下一輪再問', async () => {
  for (const broken of [undefined, new Error('逾時')]) {
    const jobs = { 1: broken };
    const { asked, logs, own } = setup(jobs);
    assert.deepEqual(await look(own, [run(1)], { s1: [check(11)] }), { 11: 0 });
    assert.match(logs[0], /^ERROR 自己的機器：有 1 組檢查讀不到/);
    jobs[1] = [job(11, 'host-a-1-1')];
    assert.deepEqual(await look(own, [run(1)], { s1: [check(11)] }), { 11: 1 });
    assert.deepEqual(asked, [1, 1]);
  }
});

test('編號：別台關掉不會換號，空出來的號一天後才給別台', () => {
  const first = numberMachines({}, ['a', 'b', 'c'], T0);
  assert.deepEqual(Object.values(first).map((m) => m.n), [1, 2, 3]);
  const later = numberMachines(first, ['c', 'd'], T0 + 60_000);
  assert.equal(later.c.n, 3);
  assert.equal(later.d.n, 4);
  const nextDay = numberMachines(later, ['c', 'e'], T0 + 25 * 3600_000);
  assert.deepEqual(Object.keys(nextDay).sort(), ['c', 'e']);
  assert.equal(nextDay.e.n, 1);
});

const main = [{ ...run(1, { event: 'push', head_branch: 'main' }), check_suite_node_id: 's' }];

test('送上看板的只有編號：機器名字不進資料庫；換一個程序編號不變', async () => {
  const c = cloudWorld({ runs: main, jobs: [job(9, 'secret-host-1798186585-1553')] });
  assert.equal(await c.boot()(), 'done');
  const { now } = c.db.data.get('console');
  assert.equal(now.own, true);
  assert.deepEqual(now.running.map((j) => j.own), [1]);
  assert.doesNotMatch(JSON.stringify([...c.db.data]), /secret-host/);

  const memo = JSON.parse(c.db.data.get('collector/memo'));
  const [id] = Object.keys(memo.ownMachines);
  await c.db.set('collector/memo', JSON.stringify({ ...memo, ownMachines: { [id]: { ...memo.ownMachines[id], n: 7 } } }));
  c.later(2);
  assert.equal(await c.boot('two')(), 'done');
  assert.deepEqual(c.db.data.get('console').now.running.map((j) => j.own), [7]);
});

test('合併包的檢查看得到在哪一台；有一筆沒有分支名、外面儲存庫取同樣的名字，看板照送、只問自己的', async () => {
  const listed = (id, over) => ({ ...run(id), from: undefined, head_repository: { full_name: 'Yooliang/asn' }, ...over });
  const runs = [listed(1), listed(2, { head_repository: { full_name: 'other/asn' } }), listed(3, { head_branch: null, head_repository: null })];
  const c = cloudWorld({ runs, jobs: [job(9, 'host-a-1-1')] });
  assert.equal(await c.boot()(), 'done');
  assert.deepEqual(c.did('GET', /\/jobs\?/).map((r) => r.path.match(/runs\/(\d+)/)[1]), ['1']);
  assert.ok(c.db.data.get('console').now.running.some((j) => j.own === 1));
});

test('問不到機器資料：看板其他部分照送', async () => {
  const c = cloudWorld({ runs: main, jobs: null });
  assert.equal(await c.boot()(), 'done');
  assert.deepEqual(c.db.data.get('console').now.running.map((j) => j.own), [0]);
});

const view = (own, github, over = {}) => ({ slots: 60, own: true, queued: [], running: [...own.map((n, i) => ({ id: `o${i}`, own: n })), ...Array.from({ length: github }, (_, i) => ({ id: `g${i}` }))], ...over });
const waits = (n, own) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, since: T0 - 600_000, kind: 'test', ...(own ? { own: 0 } : {}) }));
const byKind = (items) => [{ name: '測試', items }];
const say = (now) => verdictText(now, T0, byKind);

test('60 台那區只算 GitHub 的；自己的照台分開，還沒查到的排最後', () => {
  const now = view([2, 1, 0, 1], 3);
  assert.equal(githubJobs(now).length, 3);
  assert.deepEqual(ownMachines(now).map((g) => [g.name, g.jobs.length]), [['自有 1', 2], ['自有 2', 1], ['還沒查到在哪一台', 1]]);
  assert.equal(ownNote(now), '2 台在跑，共 4 項');
});

test('自己的機器沒在跑、讀不到、只剩還沒查到的，說法不一樣，都不寫 0 台', () => {
  assert.equal(ownNote(view([], 3)), '現在沒有在用');
  assert.equal(ownNote({ ...view([], 3), own: false }), '');
  assert.equal(ownNote(view([0, 0], 3)), '共 2 項在跑');
});

test('塞不塞只看 GitHub 的 60 台，自己機器在跑幾項不影響', () => {
  assert.match(say(view(Array(40).fill(1), 30, { queued: waits(5) })), /^不塞，GitHub 還有 30 台空著。/);
  assert.match(say(view([1], 60, { queued: waits(5) })), /^塞住了：GitHub 60 台全滿，/);
  assert.match(say(view([1], 58, { queued: waits(5) })), /^塞住了：GitHub 60 台用了 58 台，/);
});

test('只有自己的機器在排隊：不說 GitHub 塞住，另外說有幾項在等', () => {
  const now = view([1], 60, { queued: waits(5, true) });
  assert.equal(ownWaiting(now).length, 5);
  assert.equal(say(now), 'GitHub 不塞。自己的機器有 5 項在等，最久 10 分。');
  assert.match(say(view([1], 60, { queued: [...waits(2), ...waits(3, true)] })), /^塞住了：.*自己的機器有 3 項在等/);
  assert.equal(say(view([1], 0)), '不塞，送進來的馬上就跑。');
  assert.equal(say(view([], 0)), '現在沒有檢查在跑。');
});

test('沒有標記的檢查就是 GitHub 的', () => {
  const ctx = { mainBranch: 'main', prByBranch: new Map(), headByPr: new Map() };
  const out = buildNow({ runs: [run(1)], checksBySuite: new Map([['s1', [check(11), check(12), check(13, 'queue')]]]), spots: new Map([[12, 2], [13, 0]]), typical: new Map(), ctx, now: T0 });
  assert.deepEqual(out.running.map((j) => j.own), [undefined, 2]);
  assert.deepEqual(out.queued.map((j) => j.own), [0]);
  assert.deepEqual(placeOf(job(1, 'x', ['ubuntu-24.04'])), { own: false });
});
