import test from 'node:test';
import assert from 'node:assert/strict';
import { tally, toCheck } from '../collector/lib.mjs';
import { jobInfo } from '../collector/names.mjs';
import { whyNot } from '../collector/pack-rules.mjs';
import { pr, sha } from '../test-helpers/pack-world.mjs';

const shards = (name, n) => Array.from({ length: n }, (_, i) => `${name} ${i + 1}/${n}`);
const CUT = [
  { flow: 'ASN Node 測試', suite: 142341312184, at: '2026-12-29T22:58:54Z', ok: [], cut: ['node-test-run', 'scope', 'plugin-tests', 'console-tests'], gates: ['node-test'] },
  { flow: 'ASN 後端測試', suite: 142119088995, at: '2026-12-29T15:31:41Z', ok: ['owner-names-guard', 'scope'], cut: ['cloud-skill-doc', 'edge-functions-run'], gates: ['edge-functions'] },
  { flow: 'console-deploy', suite: 142341312139, at: '2026-12-29T22:58:54Z', ok: [], cut: ['scope', 'console-dryrun', 'console-deploy'], gates: ['console-gate'] },
  { flow: 'liff-deploy', suite: 142341311915, at: '2026-12-29T22:58:54Z', ok: [], cut: ['scope', 'liff-dryrun', 'liff-deploy', 'notify'], gates: ['liff-gate'] },
  { flow: 'webapp-deploy', suite: 142341312288, at: '2026-12-29T22:58:54Z', ok: [], cut: ['scope', 'webapp-dryrun', 'webapp-deploy', 'notify'], gates: ['webapp-gate'] },
  {
    flow: 'ASN 畫面截圖比對', suite: 142353949707, at: '2026-12-29T23:28:48Z', ok: ['判斷是否動到畫面', '網頁版建置與瀏覽器檢查'], gates: ['預覽站瀏覽器檢查', '手機畫面比對（彙總）'],
    cut: ['ui-shots', '設定項目效果紀錄（合併比對）', ...shards('設定項目效果紀錄', 4), ...shards('手機畫面比對', 6), ...['modern', 'line', 'aero'].map((skin) => `預覽站瀏覽器檢查（${skin}）`)],
  },
  {
    flow: 'ASN 畫面截圖比對', suite: 141917967169, at: '2026-12-29T08:21:17Z', ok: [], gates: ['預覽站瀏覽器檢查', '手機畫面比對（彙總）'], cut: ['判斷是否動到畫面'],
    off: ['單情境連跑', '網頁版建置與瀏覽器檢查', '設定項目效果紀錄 ${{ matrix.shard }}/4', '預覽站瀏覽器檢查（${{ matrix.skin }}）', 'ui-shots', '手機畫面比對 ${{ matrix.shard }}/6', '設定項目效果紀錄（合併比對）'],
  },
];

const round = ({ flow, suite, at }, results) => ({
  suites: [{ databaseId: suite, status: 'COMPLETED', conclusion: results.every(([, r]) => r === 'SUCCESS') ? 'SUCCESS' : results.some(([, r]) => r === 'CANCELLED') ? 'CANCELLED' : 'FAILURE', branch: null, workflowRun: { event: 'pull_request', createdAt: at, workflow: { name: flow } } }],
  checks: results.map(([name, conclusion], i) => ({ databaseId: suite * 100 + i, name, status: 'COMPLETED', conclusion, startedAt: at, completedAt: at, checkSuite: { databaseId: suite, workflowRun: { event: 'pull_request', createdAt: at, workflow: { name: flow } } } })),
});
const cancelled = (run) => round(run, [...run.ok.map((n) => [n, 'SUCCESS']), ...run.cut.map((n) => [n, 'CANCELLED']), ...(run.off ?? []).map((n) => [n, 'SKIPPED']), ...run.gates.map((n) => [n, 'FAILURE'])]);
const passed = (run, change = {}) => round({ ...run, suite: run.suite - 1, ...change }, [...run.ok, ...run.cut, ...run.gates].map((n) => [n, 'SUCCESS']));
const joined = (...rounds) => ({ checks: rounds.flatMap((r) => r.checks), suites: rounds.flatMap((r) => r.suites) });
const wrap = (nodes) => ({ totalCount: nodes.length, nodes });
const why = ({ checks, suites }) => whyNot({ ...pr(11, { head: sha(1) }), commits: { nodes: [{ commit: { statusCheckRollup: { contexts: wrap(checks) }, checkSuites: wrap(suites) } }] } }).join('、');
const count = ({ checks }) => tally(checks.map(toCheck));

test('#8973 整輪被取消、彙總項因此顯示沒過（真紀錄）：算被取消，不說成沒過', () => {
  for (const run of CUT) {
    const { fail, cancel, failed } = count(cancelled(run));
    assert.deepEqual([fail, failed, cancel], [0, [], run.cut.length + run.gates.length], run.flow);
    assert.doesNotMatch(why(cancelled(run)), /檢查沒過/, run.flow);
    assert.match(why(cancelled(run)), /檢查被取消/, run.flow);
  }
});

test('#8973 同一秒的另一輪全過：能進包；後來才觸發的那輪被取消：照樣擋', () => {
  for (const run of CUT) {
    assert.equal(why(joined(passed(run), cancelled(run))), '', run.flow);
    assert.match(why(joined(passed(run, { at: '2026-12-29T15:00:00Z' }), cancelled(run))), /檢查被取消/, run.flow);
  }
});

test('#8973 各項都過、只有彙總沒過：照樣算沒過', () => {
  for (const run of CUT) {
    for (const gate of run.gates) {
      const results = [...run.ok, ...run.cut, ...run.gates].map((n) => [n, n === gate ? 'FAILURE' : 'SUCCESS']);
      assert.deepEqual(count(round(run, results)).failed, [jobInfo(run.flow, gate).label]);
    }
  }
});

test('#8973 有一項真的沒過：只列那一項，不把彙總再算一次', () => {
  const [node] = CUT;
  const shots = CUT.at(-1);
  const failedOf = (run, results) => count(round(run, results)).failed;
  assert.deepEqual(failedOf(node, [['scope', 'SUCCESS'], ['node-test-run', 'FAILURE'], ['node-test', 'FAILURE']]), [jobInfo(node.flow, 'node-test-run').label]);
  assert.deepEqual(failedOf(shots, [['網頁版建置與瀏覽器檢查', 'FAILURE'], ['預覽站瀏覽器檢查（aero）', 'SUCCESS'], ['預覽站瀏覽器檢查', 'FAILURE']]), ['網頁版建置與瀏覽器檢查']);
});

test('#8973 彙總只看自己底下的項目：不相干的檢查被取消，它沒過還是沒過', () => {
  const back = CUT[1];
  const shots = CUT.at(-1);
  const rows = [
    [back, 'edge-functions', [['scope', 'SUCCESS'], ['edge-functions-run', 'SUCCESS'], ['cloud-skill-doc', 'CANCELLED']]],
    [shots, '預覽站瀏覽器檢查', [['判斷是否動到畫面', 'SUCCESS'], ['預覽站瀏覽器檢查（aero）', 'SUCCESS'], ['手機畫面比對 1/6', 'CANCELLED']]],
    [shots, '手機畫面比對（彙總）', [['判斷是否動到畫面', 'SUCCESS'], ['手機畫面比對 1/6', 'SUCCESS'], ['預覽站瀏覽器檢查（aero）', 'CANCELLED']]],
  ];
  for (const [run, gate, others] of rows) assert.deepEqual(count(round(run, [...others, [gate, 'FAILURE']])).failed, [jobInfo(run.flow, gate).label]);
});
