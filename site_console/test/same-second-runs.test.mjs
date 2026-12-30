import test from 'node:test';
import assert from 'node:assert/strict';
import { tally, toCheck } from '../collector/lib.mjs';
import { headChecks, mainState, whyNot } from '../collector/pack-rules.mjs';
import { moreChecksQuery, OVERVIEW, packQuery, SUITES } from '../collector/queries.mjs';
import { commit, pr, sha } from '../test-helpers/pack-world.mjs';

const HEAD = '7c5f7ce75f6482b01982fd40ad100f57965855ee';
const FORM = 'ASN PR 範本檢查';
const RUNS_8962 = [
  [142363509897, 162900980002, 'CANCELLED', '2026-12-29T23:52:19Z', '2026-12-29T23:52:20Z'],
  [142363546440, 162901030179, 'SUCCESS', '2026-12-29T23:52:24Z', '2026-12-29T23:55:11Z'],
  [142373731993, 162913709462, 'SUCCESS', '2026-12-30T00:17:13Z', '2026-12-30T00:17:48Z'],
  [142375213348, 162915579822, 'SUCCESS', '2026-12-30T00:20:54Z', '2026-12-30T00:20:59Z'],
  [142375213515, 162915571174, 'CANCELLED', '2026-12-30T00:20:54Z', '2026-12-30T00:20:55Z'],
].map(([suite, id, conclusion, createdAt, startedAt]) => ({ suite, id, conclusion, createdAt, startedAt, workflow: FORM, event: 'pull_request', name: 'pr-checklist' }));
const PASSED = 142375213348;
const CANCELLED = 142375213515;

const LIVE = { run: 'IN_PROGRESS', queue: 'QUEUED' };
const statusOf = (r) => ({ status: LIVE[r] ?? 'COMPLETED', conclusion: LIVE[r] ? null : r });
const runOf = ({ event, createdAt, workflow }) => ({ event, createdAt, workflow: { name: workflow } });
const checkNode = (r) => ({ databaseId: r.id, name: r.name, ...statusOf(r.conclusion), startedAt: r.startedAt, completedAt: null, checkSuite: { databaseId: r.suite, workflowRun: runOf(r) } });
const suiteNode = (r) => ({ databaseId: r.suite, ...statusOf(r.conclusion), branch: null, workflowRun: runOf(r) });
const joined = (old, more) => ({ totalCount: old.totalCount + more.length, nodes: [...old.nodes, ...more] });

function tipWith(checks, suites = checks) {
  const base = commit();
  return { statusCheckRollup: { contexts: joined(base.statusCheckRollup.contexts, checks.map(checkNode)) }, checkSuites: joined(base.checkSuites, suites.map(suiteNode)) };
}
const why = (...rows) => whyNot({ ...pr(8962, { head: HEAD }), commits: { nodes: [{ commit: tipWith(...rows) }] } }).join('、');
const edit = (suite, change) => RUNS_8962.map((r) => (r.suite === suite ? { ...r, ...change } : r));
const count = (rows) => {
  const { failed, ...counts } = tally(rows.map((r) => toCheck(checkNode(r))));
  return counts;
};
const none = { pass: 0, run: 0, queue: 0, fail: 0, cancel: 0 };

test('#8971 同一秒觸發兩輪、編號大的被取消、另一輪通過（#8962 的真紀錄）：能進包，主控台也算通過', () => {
  for (const rows of [RUNS_8962, [...RUNS_8962].reverse()]) {
    assert.equal(why(rows), '');
    assert.deepEqual(count(rows), { ...none, pass: 1 });
  }
  assert.equal(why(RUNS_8962.filter((r) => r.suite !== CANCELLED), RUNS_8962), '');
});

test('#8971 較早一輪通過、後來才觸發的一輪被取消：仍然進不了包；只有一輪而且被取消、讀不到觸發時間也一樣', () => {
  const later = edit(CANCELLED, { createdAt: '2026-12-30T00:20:55Z' });
  assert.match(why(later), /檢查被取消：說明範本檢查$/);
  assert.deepEqual(count(later), { ...none, cancel: 1 });
  assert.match(why([], later), /檢查被取消：說明範本檢查$/);
  const alone = RUNS_8962.filter((r) => r.suite === CANCELLED);
  assert.match(why(alone), /檢查被取消：說明範本檢查$/);
  const noTime = RUNS_8962.map((r) => ({ ...r, createdAt: undefined }));
  assert.match(why(noTime), /檢查被取消：說明範本檢查$/);
  assert.match(why([], noTime), /檢查被取消：說明範本檢查$/);
});

test('#8971 同一秒兩輪、沒被取消的那輪沒過：仍然進不了包，講的是沒過', () => {
  const red = edit(PASSED, { conclusion: 'FAILURE' });
  assert.match(why(red), /檢查沒過：說明範本檢查$/);
  assert.deepEqual(count(red), { ...none, fail: 1 });
  assert.match(why([], red), /檢查沒過：說明範本檢查$/);
});

test('#8971 同一秒兩輪、沒被取消的那輪還在跑或還在排：算檢查中，不先講成被取消', () => {
  for (const state of ['run', 'queue']) {
    const busy = edit(PASSED, { conclusion: state });
    const tip = headChecks(tipWith(busy));
    assert.deepEqual([tip.pending, tip.cancelled, tip.failed], [true, [], []]);
    assert.deepEqual(count(busy), { ...none, [state]: 1 });
    assert.deepEqual(headChecks(tipWith([], busy)).cancelled, []);
  }
});

test('#8971 同一秒的另一輪整輪略過、是別種觸發、別種檢查，或也被取消：仍然進不了包', () => {
  for (const change of [{ conclusion: 'SKIPPED' }, { event: 'workflow_dispatch' }, { workflow: 'ASN Linux 建置' }, { conclusion: 'CANCELLED' }]) {
    assert.match(why(edit(PASSED, change)), /檢查被取消：說明範本檢查$/);
    assert.match(why([], edit(PASSED, change)), /檢查被取消：說明範本檢查$/);
  }
});

const part = (suite, workflow) => (name, conclusion) => ({ ...RUNS_8962[4], suite, id: suite, workflow, name, conclusion });

test('#8971 被取消的那輪裡已有一項沒過：照樣擋；有幾項過了，也蓋不掉同一秒另一輪的沒過', () => {
  const broken = [...RUNS_8962, { ...RUNS_8962[4], id: 162915571175, name: 'other', conclusion: 'FAILURE' }];
  assert.match(why(broken, RUNS_8962), /檢查沒過/);
  const [ran, cut] = [PASSED, CANCELLED].map((suite) => part(suite, 'ASN Node 測試'));
  assert.deepEqual(count([ran('a', 'FAILURE'), ran('b', 'SUCCESS'), cut('a', 'SUCCESS'), cut('b', 'CANCELLED')]), { ...none, pass: 1, fail: 1 });
});

test('#8971 被取消的那輪只有彙總項因為取消而顯示沒過：照樣讓給同一秒另一輪', () => {
  const [ran, cut] = [PASSED, CANCELLED].map((suite) => part(suite, 'ASN Linux 建置'));
  const done = ['scope', 'sql-tests', 'linux-build-gate'].map((name) => ran(name, 'SUCCESS'));
  assert.deepEqual(count([...done, cut('scope', 'SUCCESS'), cut('sql-tests', 'CANCELLED'), cut('linux-build-gate', 'FAILURE')]), { ...none, pass: 3 });
});

test('#8971 主線同一秒兩輪、編號大的被取消：照另一輪算全綠', () => {
  const at = '2026-12-30T00:20:54Z';
  const flows = ['ASN Node 測試', 'ASN 後端測試', 'ASN Linux 建置'];
  const runs = (createdAt) => flows.flatMap((workflow, i) => [
    { databaseId: 10 + i, ...statusOf('SUCCESS'), branch: { name: 'main' }, workflowRun: runOf({ event: 'push', createdAt: at, workflow }) },
    { databaseId: 20 + i, ...statusOf('CANCELLED'), branch: { name: 'main' }, workflowRun: runOf({ event: 'push', createdAt, workflow }) },
  ]);
  const main = (createdAt) => mainState([{ oid: sha('a'), messageHeadline: 'Merge pull request #1', checkSuites: { nodes: runs(createdAt) } }]).state;
  assert.equal(main(at), 'green');
  assert.equal(main('2026-12-30T00:20:55Z'), 'wait');
});

test('#8971 每個讀檢查的查詢都一起讀觸發時間', () => {
  for (const text of [packQuery([11]), moreChecksQuery([{ number: 11, at: 'a' }]), SUITES, OVERVIEW]) {
    const asks = text.match(/workflowRun\{[^}]*/g);
    assert.ok(asks.length > 0);
    for (const ask of asks) assert.match(ask, /\bcreatedAt\b/);
  }
});
