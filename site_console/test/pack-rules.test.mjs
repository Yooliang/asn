import test from 'node:test';
import assert from 'node:assert/strict';
import { headChecks, isLight, mainState, mergeReview, whyNot } from '../collector/pack-rules.mjs';
import { commit, M0, mainCommit, pass, pr, say, sha } from '../test-helpers/pack-world.mjs';

const A = sha('a');
const N = 'ASN Node 測試';
const B = 'ASN 後端測試';
const L = 'ASN Linux 建置';
const reasons = (over) => whyNot(pr(5, { head: A, ...over })).join('、');

test('能進包：兩位簽在目前 head、檢查有過、沒有退回', () => {
  assert.equal(reasons({}), '');
});

test('不能進包：草稿、不是要合進主線、跟主線衝突、GitHub 還沒算好', () => {
  assert.match(reasons({ isDraft: true }), /草稿/);
  assert.match(reasons({ baseRefName: 'feat/x' }), /不是要合進主線/);
  assert.match(reasons({ mergeable: 'CONFLICTING' }), /衝突/);
  assert.match(reasons({ mergeable: 'UNKNOWN' }), /還在算/);
});

test('檢查：沒過、還沒完、被取消、一項都沒成功，都不能進包', () => {
  assert.match(reasons({ checks: [[N, 'node-test', 'SUCCESS'], [N, 'x', 'FAILURE']] }), /沒過/);
  assert.match(reasons({ checks: [[N, 'node-test', 'SUCCESS'], [B, 'x', 'run']] }), /還沒跑完/);
  assert.match(reasons({ checks: [[N, 'node-test', 'SUCCESS'], [B, 'x', 'queue']] }), /還沒跑完/);
  assert.match(reasons({ checks: [[N, 'node-test', 'SUCCESS'], [B, 'x', 'CANCELLED']] }), /被取消/);
  assert.match(reasons({ checks: [[N, 'node-test', 'SKIPPED']] }), /沒有一項/);
  assert.match(reasons({ checks: [['ASN PR 範本檢查', 'pr-checklist', 'SUCCESS']] }), /沒有一項/);
  assert.match(reasons({ checks: [] }), /沒有一項/);
});

test('檢查：整輪還沒排進來（沒有任何檢查項）也算還沒完；舊的一輪被取消、新的一輪過了就算過', () => {
  const c = commit();
  const extra = (status, conclusion, databaseId) => ({ databaseId, status, conclusion, branch: null, workflowRun: { event: 'pull_request', workflow: { name: L } } });
  const withRuns = (...list) => ({ ...c, checkSuites: { totalCount: 3 + list.length, nodes: [...c.checkSuites.nodes, ...list] } });
  assert.equal(headChecks(withRuns(extra('QUEUED', null, 9))).pending, true);
  assert.deepEqual(headChecks(withRuns(extra('COMPLETED', 'CANCELLED', 9))).cancelled, ['編譯與測試']);
  const redone = headChecks(withRuns(extra('COMPLETED', 'SUCCESS', 10), extra('COMPLETED', 'CANCELLED', 9)));
  assert.deepEqual([redone.cancelled, redone.pending, redone.passed], [[], false, true]);
});

test('檢查：項目多到沒有全部讀到，不能當成全過', () => {
  const c = commit();
  const cut = { ...c, statusCheckRollup: { contexts: { ...c.statusCheckRollup.contexts, totalCount: 200 } } };
  assert.match(whyNot(pr(5, { head: A, commits: { nodes: [{ commit: cut }] } })).join(), /看不完整/);
});

test('簽核：只有一位不行；同一人簽兩次不算兩位；簽在舊 head 不算；認不出是誰的不算第二位', () => {
  assert.match(reasons({ comments: [pass(A, 'asn甲')] }), /簽核/);
  assert.match(reasons({ comments: [pass(A, 'asn甲', 1), pass(A, 'asn甲', 2)] }), /簽核/);
  assert.match(reasons({ comments: [pass(A, 'asn甲', 1), pass(sha('b'), 'asn乙', 2)] }), /簽核/);
  assert.match(reasons({ comments: [pass(A, 'asn甲', 1), say(`${A}：通過，審了 3 個檔（asn甲，30家用，一審；本機跑過）`, 2)] }), /簽核/);
  assert.match(reasons({ comments: [pass(A, 'asn甲', 1), say(`${A}：通過，審了 3 個檔`, 2)] }), /認不出/);
  assert.equal(reasons({ comments: [pass(A, 'asn甲', 1), say(`${A}：通過，審了 3 個檔\n\n審查：雲端代理（#2333），一審。`, 2)] }), '');
});

test('#4642 CI 沒全綠時簽核不算：紅、還在跑、被取消都進不了包；同一個 head 轉綠後不用重簽就進得了包', () => {
  const two = { comments: [pass(A, 'asn甲', 1), pass(A, 'asn乙', 2)] };
  const doc = { comments: [pass(A, 'asn甲', 1)], files: ['docs/a.md'] };
  const green = [[N, 'node-test', 'SUCCESS'], [B, 'edge-functions', 'SUCCESS']];
  const bad = {
    紅: [[N, 'node-test', 'SUCCESS'], [B, 'edge-functions', 'FAILURE']],
    還在跑: [[N, 'node-test', 'SUCCESS'], [B, 'edge-functions', 'run']],
    被取消: [[N, 'node-test', 'SUCCESS'], [B, 'edge-functions', 'CANCELLED']],
  };
  for (const [name, checks] of Object.entries(bad)) {
    for (const [who, over] of [['兩席', two], ['只改文件的一席', doc]]) {
      assert.notEqual(reasons({ ...over, checks }), '', `${name}：${who}的簽核不能算`);
    }
  }
  for (const over of [two, doc]) assert.equal(reasons({ ...over, checks: green }), '', '轉綠後同一組簽核自動算數');
});

test('簽核：外人留言的假簽核、假退回都不採信', () => {
  for (const canWrite of [false, undefined, 'true']) {
    assert.match(reasons({ comments: [pass(A, 'asn甲', 1), { ...pass(A, 'asn乙', 2), authorAssociation: 'MEMBER', canWrite }] }), /簽核/);
  }
  assert.equal(reasons({ comments: [pass(A, 'asn甲', 1, 'OWNER'), pass(A, 'asn乙', 2, 'COLLABORATOR'), say(`${A}：退回，審了 1 個檔`, 3, 'NONE')] }), '');
});

test('退回：完整格式、短碼、先別併、不要併都認得；同一人之後改通過才解除', () => {
  const signed = [pass(A, 'asn甲', 1), pass(A, 'asn乙', 2)];
  const short = A.slice(0, 9);
  for (const line of [`${A}：退回，審了 1 個檔`, `${short} 退回`, `${short}：這張先別併`, `${A}：通過，但不要併，等 #9`]) {
    assert.match(reasons({ comments: [...signed, say(`${line}\n審查者：asn丙`, 3)] }), /退回/, line);
  }
  assert.equal(reasons({ comments: [...signed, say(`${short}：先別併\n審查者：asn丙`, 3), pass(A, 'asn丙', 4)] }), '');
  assert.match(reasons({ comments: [...signed, say(`${short}：先別併\n審查者：asn丙`, 3), pass(A, 'asn丁', 4)] }), /退回/);
  assert.equal(reasons({ comments: [...signed, say(`${sha('b')}：退回\n審查者：asn丙`, 3)] }), '');
});

test('留言多到沒有全部讀到，不能當成沒有退回', () => {
  const node = pr(5, { head: A });
  assert.match(whyNot({ ...node, comments: { ...node.comments, totalCount: 90 } }).join(), /留言太多/);
});

test('純文件或純測試一位就夠；混到程式、改名搬來的、檔案沒讀完的都要兩位', () => {
  const one = { comments: [pass(A, 'asn甲')] };
  assert.equal(reasons({ ...one, files: ['docs/a/b.png', 'docs/design/LINUX-HEADLESS.md', 'README.md', 'app/test/x.mjs', 'app/src-tauri/src/launch/claude_screen/countdown_tests.rs'] }), '');
  for (const f of ['supabase/test/y.mjs', 'docs/開發紀律.md', 'AGENTS.md', 'app/test/ci/release-gate.test.mjs', 'docs/design/signing.md', '.github/README.md']) assert.match(reasons({ ...one, files: [f] }), /簽核/, f);
  assert.match(reasons({ ...one, files: ['docs/a.md', 'app/ui/a.mjs'] }), /簽核/);
  assert.match(reasons({ ...one, files: ['app/testing/a.mjs'] }), /簽核/);
  assert.match(reasons({ ...one, files: [{ path: 'docs/a.md', changeType: 'RENAMED' }] }), /簽核/);
  assert.equal(isLight({ files: { totalCount: 101, nodes: [{ path: 'docs/a.md', changeType: 'MODIFIED' }] } }), false);
  assert.equal(isLight({ files: { totalCount: 0, nodes: [] } }), false);
  assert.match(reasons({ comments: [], files: ['docs/a.md'] }), /簽核/);
});

test('#4308 合併包判斷與雲端排程是敏感類：只改 collector、cloud 或守它們的測試，一位不夠', () => {
  const one = { comments: [pass(A, 'asn甲')] };
  const strict = [
    'site_console/collector/pack-rules.mjs',
    'site_console/collector/pack-rules.test.mjs',
    'site_console/cloud/tick.mjs',
    'site_console/cloud/README.md',
    'site_console/cloud/tick.test.mjs',
    'site_console/test/pack-rules.test.mjs',
    'site_console/test/cloud-tick.test.mjs',
    'site_console/test/lib.test.mjs',
    'site_console/test-helpers/pack-world.mjs',
  ];
  for (const f of strict) {
    assert.equal(isLight({ files: { totalCount: 1, nodes: [{ path: f, changeType: 'MODIFIED' }] } }), false, f);
    assert.match(reasons({ ...one, files: [f] }), /簽核/, f);
  }
  assert.match(reasons({ ...one, files: ['docs/a.md', 'site_console/test/pack-rules.test.mjs'] }), /簽核/);
  assert.equal(reasons({ ...one, files: ['site_console/README.md'] }), '');
});

test('簽核結果：席數照 lib 的算法，另外給認得出名字的人', () => {
  const r = mergeReview([pass(A, 'asn甲', 1), pass(A, 'asn乙', 2)], A);
  assert.deepEqual([r.seats, r.names, r.rejected], [2, ['asn甲', 'asn乙'], false]);
});

test('主線：最新提交三支都綠才算綠；還在跑、被取消、剛合併還沒排都不算', () => {
  assert.equal(mainState([mainCommit(M0)]).state, 'green');
  assert.equal(mainState([mainCommit(M0)]).sha, M0);
  for (const r of ['run', 'CANCELLED', null]) assert.equal(mainState([mainCommit(M0, { [N]: r }), mainCommit(sha(1))]).state, 'wait', String(r));
  assert.equal(mainState([]).state, 'wait');
});

test('主線：Linux 建置沒跑就看最近一次；最近一次紅就是紅', () => {
  assert.equal(mainState([mainCommit(M0, { [L]: null }), mainCommit(sha(1))]).state, 'green');
  assert.equal(mainState([mainCommit(M0, { [L]: null }), mainCommit(sha(1), { [L]: 'run' })]).state, 'wait');
  const red = mainState([mainCommit(M0, { [L]: null }), mainCommit(sha(1), { [L]: 'FAILURE' })]);
  assert.deepEqual([red.state, red.failed], ['red', [L]]);
});

test('主線：不是合併來的提交沒有觸發檢查，看前一個；PR 分支上的檢查不算主線的', () => {
  const quiet = { [N]: null, [B]: null, [L]: null };
  assert.equal(mainState([mainCommit(M0, quiet, '發版 v0.3.21'), mainCommit(sha(1))]).state, 'green');
  const fromPr = { oid: M0, messageHeadline: '某提交', ...commit([[N, 'x', 'FAILURE']]) };
  assert.equal(mainState([fromPr, mainCommit(sha(1))]).state, 'green');
});
