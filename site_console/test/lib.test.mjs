import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNow, checkState, latestChecks, prStage, reviewerOf, reviewStatus, settleAggregates, shortTitle, tally } from '../collector/lib.mjs';
import { jobInfo, workflowInfo } from '../collector/names.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const say = (body, min = 0) => ({ canWrite: true, body, createdAt: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() });
const check = (name, state, min = 0, workflow = 'W') => ({ id: min, workflow, name, state, startedAt: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() });

test('簽核：只認目前這一版、完整 40 碼、開頭第一行', () => {
  assert.equal(reviewStatus([say(`${A}：通過，審了 3 個檔`)], A).seats, 1);
  assert.equal(reviewStatus([say(`${B}：通過`)], A).seats, 0);
  assert.equal(reviewStatus([say(`${A.slice(0, 8)}：通過`)], A).seats, 0);
  assert.equal(reviewStatus([say(`二審核可 ${A}`)], A).seats, 0);
  assert.equal(reviewStatus([say(`${A}：意見回覆，再貼通過`)], A).seats, 0);
});

test('簽核：同一段重貼、同一人重簽只算一席；兩個人算兩席', () => {
  const x = say(`${A}：通過\n\n審查者：asn雯（工作機）`);
  assert.equal(reviewStatus([x, { ...x, createdAt: say('', 5).createdAt }], A).seats, 1);
  assert.equal(reviewStatus([x, say(`${A}：通過，補充\n審查者：asn雯`, 3)], A).seats, 1);
  assert.equal(reviewStatus([x, say(`${A}：通過，審了 3 個檔（二審；未本機跑測試）`, 3)], A).seats, 2);
});

test('簽核：退回要看得到，同一個人後來改通過就解除', () => {
  const no = say(`${A}：退回，審了 6 個檔（asn雯，一審；未本機跑）`);
  assert.deepEqual(reviewStatus([no], A), { seats: 0, rejected: true });
  assert.deepEqual(reviewStatus([no], B), { seats: 0, rejected: false });
  assert.deepEqual(reviewStatus([no, say(`${A}：通過（asn雯，一審；再看一次）`, 9)], A), { seats: 1, rejected: false });
});

test('署名：夥伴實際用過的幾種寫法都認得', () => {
  const signed = {
    asn雯: '\n\n審查者：asn雯（工作機）',
    雲端代理: '，審了 3 個檔\n\n審查：雲端代理（#2333），一審。',
    asn佩: '\n\n審查（asn佩，本機席）。範圍沒問題',
    芋圓: '\n\n第二席（芋圓）看過：',
    米粒: '\nYooliang/asn#3417 一審（米粒），實際審了 3 個檔。',
    asn雪: '\n#3511 簽核（asn雪）：head 未變',
    asn西川: '，審了 45 個檔（asn西川，30家用，一審重簽；整張重看過）',
  };
  for (const [who, text] of Object.entries(signed)) assert.equal(reviewerOf(`${A}：通過${text}`), who);
  for (const text of ['> 審查者：asn甲', '  審查（asn甲，二審）', '　審查者：asn甲', '- **審查者：asn甲', '### 第二席（asn甲）', '一審重簽（asn甲，重看）']) {
    for (const line of ['\n', '\r\n']) assert.equal(reviewerOf(`${A}：通過${line}${line}${text}${line}其他`), 'asn甲', text);
  }
  assert.equal(reviewerOf(`${A}：通過\n\n內文提到 審查者：別人 不算`), '');
  assert.equal(reviewerOf(`${A}：通過\n\n審查者：\n\n別人寫的下一段`), '');
  assert.equal(reviewerOf(`${A}：通過，審了 9 個檔（二審；未本機跑測試，僅核程式）`), '');
});

test('同名檢查只取最新一次，舊的取消不影響', () => {
  const out = latestChecks([check('pr-checklist', 'cancel', 1), check('pr-checklist', 'pass', 2), check('pr-checklist', 'pass', 2, 'X')]);
  assert.deepEqual(out.map((c) => c.state), ['pass', 'pass']);
});

const FORM = [
  [162709311221, 142207123412, 'cancelled', '18:20:07'],
  [162709389554, 142207169127, 'failure', '18:20:20'],
  [162709883866, 142207603959, 'success', '18:21:01'],
  [162721750768, 142207123412, 'cancelled', '18:39:58'],
  [162721823530, 142207169127, 'failure', '18:40:04'],
].map(([id, round, conclusion, at]) => ({ id, round, workflow: 'ASN PR 範本檢查', event: 'pull_request', name: 'pr-checklist', state: checkState({ status: 'completed', conclusion }), startedAt: `2026-12-29T${at}Z` }));
const quiet = { pass: 0, run: 0, queue: 0, fail: 0, cancel: 0, failed: [] };

test('#8915 重跑前面那輪（#8834 的真紀錄）：後面那輪已經過了，就看後面那輪；同一輪自己重跑才看時間', () => {
  for (const list of [FORM, [...FORM].reverse()]) assert.deepEqual(tally(list), { ...quiet, pass: 1 });
  const again = { ...FORM[4], round: FORM[2].round };
  assert.deepEqual(tally([...FORM, again]), { ...quiet, fail: 1, failed: ['說明範本檢查'] });
  assert.equal(tally(FORM.map((c, i) => (i === 2 ? { ...c, event: 'workflow_dispatch' } : c))).fail, 1);
  assert.equal(tally(FORM.map((c) => ({ ...c, round: 0 }))).fail, 1);
});

test('#8915 後面那輪沒過、重跑前面那輪卻過了：還是沒過；中間有人手動跑過，答案也不跟著讀到的順序變', () => {
  const [first, second] = [FORM[1], FORM[2]];
  const red = { ...second, state: 'fail' };
  const redo = { ...first, id: FORM[4].id, state: 'pass', startedAt: FORM[4].startedAt };
  for (const list of [[red, redo], [redo, red]]) assert.equal(tally(list).fail, 1);
  const byHand = { ...second, id: 162715000000, round: 142210000000, event: 'workflow_dispatch', state: 'fail', startedAt: '2026-12-29T18:30:00Z' };
  const [a, b, c] = [{ ...second, state: 'pass' }, { ...redo, state: 'pass' }, byHand];
  for (const list of [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) assert.deepEqual(tally(list), { ...quiet, fail: 1, failed: ['說明範本檢查'] });
});

test('#8889 主控台的檢查數字：後面有新的一輪時，前一輪被取消的不算（#8888 的真紀錄）', () => {
  const at = (name, state, round) => ({ id: round, round, workflow: 'ASN Linux 建置', event: 'pull_request', name, state, startedAt: '2026-12-29T16:27:30Z' });
  const early = at('sql-tests', 'cancel', 142148659028);
  assert.deepEqual(tally([early, at('sql-tests (1)', 'pass', 142148661743)]), { ...quiet, pass: 1 });
  assert.deepEqual(tally([early]), { ...quiet, cancel: 1 });
});

test('彙整項：各份被取消 → 不算沒過；各份沒過 → 只算各份；各份都過 → 真的沒過', () => {
  const gate = check('手機畫面比對（彙總）', 'fail', 9);
  assert.equal(settleAggregates([check('手機畫面比對 1/6', 'cancel'), gate])[1].state, 'cancel');
  assert.equal(settleAggregates([check('手機畫面比對 1/6', 'fail'), gate])[1].state, 'skip');
  assert.equal(settleAggregates([check('手機畫面比對 1/6', 'pass'), gate])[1].state, 'fail');
});

test('#4889 整支彙總閘：別的 job 已紅不重複算，只有閘自己紅才算；名稱顯示中文', () => {
  const gate = check('linux-build-gate', 'fail', 9, 'ASN Linux 建置');
  const rust = (state) => check('rust-test', state, 1, 'ASN Linux 建置');
  assert.equal(settleAggregates([rust('fail'), gate])[1].state, 'skip');
  assert.equal(settleAggregates([rust('pass'), check('smoke-ui-gate', 'fail', 2, 'ASN Linux 建置'), gate])[2].state, 'skip');
  assert.equal(settleAggregates([rust('pass'), check('scope', 'pass', 0, 'ASN Linux 建置'), gate])[2].state, 'fail');
  assert.equal(settleAggregates([check('rust-test', 'fail', 1, '別支'), gate])[1].state, 'fail');
  assert.equal(jobInfo('ASN Linux 建置', 'linux-build-gate').label, '編譯與測試（彙總）');
});

test('#3893 官網的整支彙總閘：演練已紅不重複算，只有閘自己紅才算；名稱顯示中文', () => {
  const gate = check('site-gate', 'fail', 9, 'site-deploy');
  assert.equal(settleAggregates([check('site-dryrun', 'fail', 1, 'site-deploy'), gate])[1].state, 'skip');
  assert.equal(settleAggregates([check('site-dryrun', 'cancel', 1, 'site-deploy'), gate])[1].state, 'cancel');
  assert.equal(settleAggregates([check('scope', 'pass', 0, 'site-deploy'), gate])[1].state, 'fail');
  assert.equal(jobInfo('site-deploy', 'site-gate').label, '官網上線前檢查（彙總）');
  assert.deepEqual(jobInfo('site-deploy', 'scope'), { label: '判斷官網要不要演練', kind: 'site' });
  assert.deepEqual(jobInfo('ASN Linux 建置', 'scope'), { label: '判斷要跑哪些', kind: 'build' });
});

test('#3893 終端機自建的整支彙總閘：建置已紅不重複算，只有閘自己紅才算；名稱顯示中文', () => {
  const flow = 'WezTerm 自建（20240203 正式版＋上游';
  const gate = check('wezterm-gate', 'fail', 9, flow);
  assert.equal(settleAggregates([check('Windows（windows-2022）', 'fail', 1, flow), gate])[1].state, 'skip');
  assert.equal(settleAggregates([check('判斷終端機要不要重建', 'pass', 0, flow), gate])[1].state, 'fail');
  assert.equal(jobInfo(flow, 'wezterm-gate').label, '終端機自建（彙總）');
  assert.equal(workflowInfo(flow).label, '終端機自建');
});

test('階段：沒過 > 退回 > 衝突 > 在跑 > 排隊 > 等審 > 可以合併；草稿不會說可以合併', () => {
  const t = { pass: 5, run: 0, queue: 0, fail: 0, cancel: 0 };
  const pr = { t, seats: 2, rejected: false, conflict: false, draft: false };
  assert.equal(prStage(pr), 'ready');
  assert.equal(prStage({ ...pr, draft: true }), 'draftReady');
  assert.equal(prStage({ ...pr, seats: 1 }), 'review');
  assert.equal(prStage({ ...pr, t: { ...t, queue: 1 } }), 'queued');
  assert.equal(prStage({ ...pr, t: { ...t, queue: 1, run: 1 } }), 'running');
  assert.equal(prStage({ ...pr, t: { ...t, cancel: 1 } }), 'cancelled');
  assert.equal(prStage({ ...pr, conflict: true }), 'conflict');
  assert.equal(prStage({ ...pr, rejected: true, t: { ...t, fail: 1 } }), 'failed');
});

test('隊伍：卡超過一天的殘留另外記，舊版本的檢查標出來', () => {
  const now = Date.UTC(2026, 0, 3);
  const run = (id, over) => ({ id, name: 'ASN Node 測試', event: 'pull_request', status: 'queued', head_branch: 'x', head_sha: A, check_suite_node_id: `s${id}`, created_at: new Date(now - 60_000).toISOString(), ...over });
  const ctx = { mainBranch: 'main', prByBranch: new Map([['x', 7]]), headByPr: new Map([[7, B]]) };
  const out = buildNow({
    runs: [run(1), run(2, { event: 'push', head_branch: 'main', created_at: '2026-01-01T00:00:00Z' }), run(3, { head_sha: B, status: 'in_progress' })],
    checksBySuite: new Map([['s3', [check('node-test', 'run'), check('x', 'queue'), check('y', 'pass')]]]),
    typical: new Map(),
    ctx,
    now,
  });
  assert.equal(out.stuck.n, 1);
  assert.deepEqual(out.queued.map((q) => [q.pr, q.old]).sort(), [[7, false], [7, true]].sort());
  assert.equal(out.running.length, 1);
});

test('名稱：分份、沒展開的樣板字串、沒見過的名字', () => {
  assert.equal(jobInfo('ASN Linux 建置', 'sql-tests (2)').label, '資料規則測試 2');
  assert.equal(jobInfo('ASN Linux 建置', 'smoke-ui (${{ matrix.shard }}/${{ strategy.job-total }})').label, '開畫面試跑');
  assert.equal(jobInfo('新流程', 'mystery').label, 'mystery');
  assert.equal(shortTitle('fix(#3261): 手機表格固定位置（#3261 第 2 步）'), '手機表格固定位置');
});
