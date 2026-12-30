import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, decide } from '../collector/pack-lib.mjs';
import { headChecks, whyNot } from '../collector/pack-rules.mjs';
import { readView } from '../collector/pack.mjs';
import { moreChecksQuery, moreFilesQuery, olderCommentsQuery, OVERVIEW, packQuery, SUITES } from '../collector/queries.mjs';
import { commit, full, M0, mainCommit, overview, pass, pr, say, sha, TEN, world } from '../test-helpers/pack-world.mjs';

const FLOW = '.github/workflows/a.yml';
const BY_HAND = /這張要人工合/;
const did = (w, method, re) => w.calls.filter((c) => c.method === method && re.test(c.path));
const members = (w) => w.state.pack?.prs.map((p) => p.n);
const DENIED = { status: 403, message: 'refusing to allow a GitHub App to create or update workflow `.github/workflows/a.yml` without `workflows` permission' };
async function opened(prs, opt) {
  const w = world(opt);
  const p = w.boot();
  await p.round(overview(prs));
  return { w, p, prs };
}

test('改到檢查流程的那張跳過並寫明要人工合，其他照常開包', async () => {
  const { w } = await opened([...full({ 12: pr(12, { files: ['app/a.mjs', FLOW] }) }), pr(21)], { workflows: false });
  assert.deepEqual(members(w), [...TEN.filter((n) => n !== 12), 21]);
  assert.ok(w.logs.some((l) => l.includes('跳過 #12') && BY_HAND.test(l)));
});

test('搬進來、刪掉檢查流程的檔案也算；檔案太多看不完整的當成可能有；別處的改名不算', async () => {
  const moved = pr(11, { files: [{ path: '.github/workflows/b.yml', changeType: 'RENAMED' }] });
  const deleted = pr(12, { files: [{ path: FLOW, changeType: 'DELETED' }] });
  const many = pr(13);
  const big = { ...many, files: { ...many.files, totalCount: 101 } };
  const elsewhere = pr(14, { files: [{ path: 'app/b.mjs', changeType: 'RENAMED' }] });
  const rest = [16, 17, 18, 19, 20, 21, 22, 23, 24].map((n) => pr(n));
  const { picked, skipped } = decide({ prs: [moved, deleted, big, elsewhere, ...rest], commits: [mainCommit(M0)] }, null, { workflows: false });
  assert.deepEqual(picked.map((p) => p.number), [14, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  assert.equal(skipped.length, 3);
  for (const s of skipped) assert.match(s.why, BY_HAND);
});

test('工作機的身分不受影響：改到檢查流程的照樣進包', async () => {
  const { w } = await opened(full({ 12: pr(12, { files: [FLOW] }) }));
  assert.deepEqual(members(w), TEN);
});

test('併的時候 GitHub 才說不准：只跳過那張，不停整包；主線動過也不再試，等它換版', async () => {
  const eleven = [...full(), pr(21)];
  const { w, p } = await opened(eleven, { workflows: false, deny: { [sha(2)]: DENIED } });
  await p.round(overview(eleven));
  assert.deepEqual(members(w), [...TEN.filter((n) => n !== 12), 21]);
  assert.equal(w.logs.some((l) => l.startsWith('ERROR')), false);
  w.state = { ...w.state, pack: null };
  w.refs.clear();
  const tries = did(w, 'POST', /merges$/).length;
  await p.round(overview(full(), [mainCommit(sha('9'))]));
  assert.equal(did(w, 'POST', /merges$/).length, tries);
  assert.ok(w.logs.some((l) => l.includes('跳過 #12') && BY_HAND.test(l)));
});

test('別的 403（例如打太快）不當成要人工合：這一輪收掉，等一下重來', async () => {
  const { w } = await opened(full(), { workflows: false, deny: { [sha(1)]: { status: 403, message: 'You have exceeded a secondary rate limit' } } });
  assert.ok(w.logs.some((l) => l.startsWith('ERROR')));
  assert.deepEqual(w.state.conflicts, []);
});

test('最後合進主線時 GitHub 不准：停住並通知，不一直重試', async () => {
  const { w, p, prs } = await opened(full(), { workflows: false });
  w.denyFinal = DENIED;
  const now = overview([...prs, w.packNode()]);
  await p.round(now);
  await p.round(now);
  assert.equal(did(w, 'PUT', /merge$/).length, 1);
  assert.match(w.state.pack.stopped, /人工/);
  assert.equal(w.mails.length, 1);
});

test('還有留言的人沒認完：不進包；已經在包裡的先不合', async () => {
  const flooded = (n, who, count) => pr(n, { comments: [pass(sha(n % 10), 'asn甲', 1), pass(sha(n % 10), 'asn乙', 2), ...Array.from({ length: count }, (_, i) => pass(sha(n % 10), 'x', 3, `${who}${i}`))] });
  const { w, p } = await opened([...full({ 12: flooded(12, '路人', 12) }), pr(21)]);
  assert.deepEqual(members(w), [...TEN.filter((n) => n !== 12), 21]);
  assert.ok(w.logs.some((l) => /跳過 #12：還在確認/.test(l)));
  const later = [...full({ 11: flooded(11, '外人', 25), 12: null }), pr(21), w.packNode()];
  for (let i = 0; i < 2; i += 1) await p.round(overview(later));
  assert.equal(did(w, 'PUT', /merge$/).length, 0);
  await p.round(overview(later));
  assert.equal(did(w, 'PUT', /merge$/).length, 1);
});

test('通知帶著包的編號與是哪一件事；主線紅沒有包的編號', async () => {
  const { w, p, prs } = await opened(full());
  await p.round(overview([...prs, w.packNode()]));
  assert.deepEqual(w.notes.map(({ key, n }) => [key.split(':')[0], n]), [['merged', 3701]]);
  const red = world();
  await red.boot().round(overview([pr(11)], [mainCommit(M0, { 'ASN Node 測試': 'FAILURE' })]));
  assert.deepEqual(red.notes, [{ key: 'main', n: undefined }]);
});

test('動手前一定先記好：記不進去就什麼都不做', async () => {
  const w = world();
  w.saveFails = true;
  await w.boot().round(overview(full()));
  assert.equal(w.writes().length, 0);
  assert.equal(w.logs.filter((l) => l.startsWith('ERROR')).length, 1);
});

test('讀細節時一定先認人再判', async () => {
  const node = pr(11, { comments: [pass(sha(1), 'asn甲', 1, 'CONTRIBUTOR'), say('路人', 2, 'NONE')] });
  const github = {
    graphql: async () => ({ repository: { p11: { state: 'OPEN', ...node }, mainline: { target: { history: { nodes: [] } } } } }),
    vouch: async (nodes) => nodes.map((p) => ({ ...p, vouched: true })),
  };
  const view = await readView(github, overview([node]), null);
  assert.equal(view.prs[0].vouched, true);
  assert.match(describe(decide({ prs: [node], commits: [mainCommit(M0)] }, null)), /還沒有人簽核|簽核只有 0 位/);
});

test('#8239 留言超過 60 則往前翻頁讀完：兩席齊能進包，最前面那則退回仍擋得住', async () => {
  const head = sha(1);
  const filler = (from, count) => Array.from({ length: count }, (_, i) => ({ id: `c${from + i}`, ...say('討論', from + i) }));
  const signed = [pass(head, 'asn甲', 200), pass(head, 'asn乙', 201)].map((c, i) => ({ id: `s${i}`, ...c }));
  const pages = {
    first: { totalCount: 126, nodes: [...filler(66, 58), ...signed], pageInfo: { hasPreviousPage: true, startCursor: 'cur66' } },
    cur66: { totalCount: 126, nodes: filler(6, 60), pageInfo: { hasPreviousPage: true, startCursor: 'cur6' } },
    cur6: { totalCount: 126, nodes: [{ id: 'c0', ...say(`${head}：退回，審了 1 個檔\n審查者：asn丙`, 0) }, ...filler(1, 5)], pageInfo: { hasPreviousPage: false, startCursor: 'cur0' } },
  };
  const node = pr(11, { head });
  const asked = [];
  const github = {
    graphql: async (query) => {
      const before = /before:"(cur\d+)"/.exec(query)?.[1];
      asked.push(before ?? 'first');
      const comments = pages[before ?? 'first'];
      return { repository: before
        ? { p11: { comments } }
        : { p11: { state: 'OPEN', ...node, comments }, mainline: { target: { history: { nodes: [] } } } } };
    },
    vouch: async (nodes) => nodes,
  };
  const view = await readView(github, overview([node]), null);
  assert.deepEqual(asked, ['first', 'cur66', 'cur6']);
  assert.equal(view.prs[0].comments.nodes.length, 126);
  assert.equal(view.prs[0].comments.nodes[0].id, 'c0');
  assert.match(whyNot(view.prs[0]).join(), /有沒解決的退回/);
  const clean = { ...view.prs[0], comments: { totalCount: 125, nodes: view.prs[0].comments.nodes.slice(1) } };
  assert.equal(whyNot(clean).join(), '');
});

const NODE = 'ASN Node 測試';
const twice = (late = 'SUCCESS') => [
  ...Array.from({ length: 78 }, (_, i) => [NODE, `job-${i}`, i % 9 ? 'SUCCESS' : 'CANCELLED']),
  ...Array.from({ length: 78 }, (_, i) => [NODE, `job-${i}`, i === 77 ? late : 'SUCCESS']),
];
async function readChecks(checks, { head = sha(1), moved = head, stuck = false } = {}) {
  const tip = { ...commit(checks), checkSuites: commit().checkSuites };
  const all = tip.statusCheckRollup.contexts.nodes;
  const page = (from) => ({ commits: { nodes: [{ commit: { ...tip, statusCheckRollup: { contexts: { totalCount: all.length, nodes: all.slice(from, from + 100), pageInfo: { hasNextPage: from + 100 < all.length, endCursor: `cur${from + 100}` } } } } }] } });
  const node = { ...pr(11, { head }), ...page(0) };
  const asked = [];
  const github = {
    graphql: async (query) => {
      const after = Number(/contexts\(first:100,after:"cur(\d+)"\)/.exec(query)?.[1] ?? 0);
      asked.push(after);
      if (after) assert.match(query, /p11:pullRequest\(number:11\)\{headRefOid /);
      return { repository: after
        ? { p11: { headRefOid: moved, ...page(stuck ? 0 : after) } }
        : { p11: { state: 'OPEN', ...node }, mainline: { target: { history: { nodes: [] } } } } };
    },
    vouch: async (nodes) => nodes,
  };
  const view = await readView(github, overview([node]), null);
  return { asked, why: whyNot(view.prs[0]).join(), seen: view.prs[0].commits.nodes[0].commit.statusCheckRollup.contexts.nodes.length };
}

test('#8889 整套檢查跑過兩次、超過 100 筆：往後翻頁讀完，每一項看最後一次，能進包', async () => {
  assert.deepEqual(await readChecks(twice()), { asked: [0, 100], why: '', seen: 156 });
});

test('#8889 第 101 筆以後沒過或還在跑：照樣擋下', async () => {
  assert.match((await readChecks(twice('FAILURE'))).why, /檢查沒過/);
  assert.match((await readChecks(twice('run'))).why, /檢查還沒跑完/);
});

test('#8889 翻頁途中換了版本，或一直翻到同一頁：不算讀完，這一輪不進包', async () => {
  for (const odd of [{ moved: sha(2) }, { stuck: true }]) {
    const { asked, why, seen } = await readChecks(twice(), odd);
    assert.deepEqual([asked, seen], [[0, 100], 100]);
    assert.match(why, /檢查項目看不完整/);
  }
});

test('#8889 沒超過 100 筆的不多問', async () => {
  assert.deepEqual((await readChecks(twice().slice(78))).asked, [0]);
});

const BUILD = 'ASN Linux 建置';
const SHOTS = 'ASN 畫面截圖比對';
const parts = (name, n) => Array.from({ length: n }, (_, i) => name.replace('*', i + 1));
const EARLY = [
  ...['scope', 'sql-tests', 'smoke-ui (${{ matrix.shard }}/${{ strategy.job-total }})'].map((name) => [BUILD, name, 'CANCELLED', 142148659028]),
  ...['手機畫面比對 ${{ matrix.shard }}/6', '設定項目效果紀錄 ${{ matrix.shard }}/4', '預覽站瀏覽器檢查（${{ matrix.skin }}）'].map((name) => [SHOTS, name, 'CANCELLED', 142148659335]),
  [SHOTS, '手機畫面比對（彙總）', 'FAILURE', 142148659335],
];
const LATER = [
  ...['scope', ...parts('sql-tests (*)', 4), ...parts('smoke-ui (*/4)', 4)].map((name) => [BUILD, name, 'SUCCESS', 142148661743]),
  ...[...parts('手機畫面比對 */6', 6), '手機畫面比對（彙總）', ...parts('設定項目效果紀錄 */4', 4), '預覽站瀏覽器檢查（aero）'].map((name) => [SHOTS, name, 'SUCCESS', 142148661550]),
];
const swap = (list, name, r) => list.map((c) => (c[1] === name ? [c[0], c[1], r, c[3]] : c));

test('#8889 剛開就改目標，前一輪還沒分份就被取消（#8888 的真紀錄）：後面那輪都過就能進包', async () => {
  assert.equal((await readChecks([...EARLY, ...LATER])).why, '');
  assert.equal((await readChecks([...LATER, ...EARLY.filter(([, , r]) => r === 'CANCELLED')])).why, '');
});

test('#8889 最後那輪自己被取消、沒過、還在跑，或前一輪真的沒過而後面沒再跑那一項：照樣擋下', async () => {
  const last = (r) => readChecks([...EARLY, ...swap(LATER, 'sql-tests (2)', r)]);
  assert.match((await last('CANCELLED')).why, /檢查被取消：資料規則測試 2$/);
  assert.match((await last('FAILURE')).why, /檢查沒過：資料規則測試 2$/);
  assert.match((await last('run')).why, /檢查還沒跑完/);
  assert.match((await readChecks([...swap(EARLY, 'sql-tests', 'FAILURE'), ...LATER])).why, /檢查沒過：資料規則測試$/);
});

test('#8889 後一輪剛開始跑、彙總還沒出現：算檢查中，不把前一輪的彙總講成沒過；前一輪較晚才收掉的也蓋不掉後一輪的沒過', () => {
  const started = LATER.filter(([, name]) => /^(scope|手機畫面比對 [12]\/6)$/.test(name)).map(([flow, name, , round]) => [flow, name, name === 'scope' ? 'SUCCESS' : 'run', round]);
  const busy = headChecks(commit([...EARLY, ...started]));
  assert.deepEqual([busy.failed, busy.cancelled, busy.pending], [[], [], true]);
  const late = headChecks({ ...commit([...swap(LATER, 'scope', 'FAILURE'), ...EARLY]), checkSuites: commit().checkSuites });
  assert.equal(late.failed.length, 1);
  assert.deepEqual(late.cancelled, []);
});

test('#8889 同一輪重跑過：先前沒過的那份已經過了、彙總還是沒過，照樣擋下', () => {
  const again = [[SHOTS, '手機畫面比對 1/6', 'FAILURE', 142148661550], ...swap(LATER, '手機畫面比對（彙總）', 'FAILURE')];
  assert.equal(headChecks({ ...commit(again), checkSuites: commit().checkSuites }).failed.length, 1);
});

test('#8889 只有同一個流程、同一種觸發的後一輪才蓋得過前面被取消的', () => {
  const [first, ...rest] = commit([EARLY[1], ...LATER]).statusCheckRollup.contexts.nodes;
  const cancelled = (node) => headChecks({ statusCheckRollup: { contexts: { totalCount: 1, nodes: [node, ...rest] } } }).cancelled;
  const other = (run) => ({ ...first, checkSuite: { ...first.checkSuite, workflowRun: { ...first.checkSuite.workflowRun, ...run } } });
  assert.deepEqual(cancelled(first), []);
  assert.equal(cancelled(other({ event: 'push' })).length, 1);
  assert.equal(cancelled(other({ workflow: { name: NODE } })).length, 1);
  assert.equal(cancelled({ ...first, checkSuite: { workflowRun: first.checkSuite.workflowRun } }).length, 1);
});

test('翻頁的查詢括號成對，兩張一起問時各用各的位置', () => {
  const list = [{ number: 11, at: 'a' }, { number: 12, at: 'b' }];
  for (const text of [packQuery([11]), olderCommentsQuery(list), moreChecksQuery(list), moreFilesQuery(list)]) {
    let depth = 0;
    for (const c of text) { depth += { '{': 1, '}': -1 }[c] ?? 0; assert.ok(depth >= 0); }
    assert.equal(depth, 0);
  }
  assert.match(packQuery([11]), /pageInfo\{hasNextPage endCursor\}/);
  for (const text of [packQuery([11]), moreChecksQuery(list), SUITES, OVERVIEW]) assert.match(text, /checkSuite\{databaseId workflowRun\{/);
  for (const text of [packQuery([11]), moreFilesQuery(list)]) assert.match(text, /files\(first:100[^)]*\)\{totalCount nodes\{path changeType\} pageInfo\{hasNextPage endCursor\}\}/);
  for (const text of [moreChecksQuery(list), moreFilesQuery(list)]) assert.match(text, /number:11\).*after:"a"[^]*number:12\).*after:"b"/);
});

async function readFiles(count, { flowAt = -1, moved = sha(1), stuck = false, total = count, workflows = false } = {}) {
  const paths = Array.from({ length: count }, (_, i) => ({ path: i === flowAt ? FLOW : `app/ui/${i}.mjs`, changeType: 'MODIFIED' }));
  const page = (from) => ({ totalCount: count, nodes: paths.slice(from, from + 100), pageInfo: { hasNextPage: from + 100 < count, endCursor: `cur${from + 100}` } });
  const node = { ...pr(11, { head: sha(1) }), files: page(0) };
  const asked = [];
  const github = {
    graphql: async (query) => {
      const after = Number(/files\(first:100,after:"cur(\d+)"\)/.exec(query)?.[1] ?? 0);
      asked.push(after);
      if (after) assert.match(query, /p11:pullRequest\(number:11\)\{headRefOid /);
      return { repository: after
        ? { p11: { headRefOid: moved, files: { ...page(stuck ? 0 : after), totalCount: total } } }
        : { p11: { state: 'OPEN', ...node }, mainline: { target: { history: { nodes: [] } } } } };
    },
    vouch: async (nodes) => nodes,
  };
  const view = await readView(github, overview([node]), null);
  return { asked, why: whyNot(view.prs[0], { workflows }).join(), seen: view.prs[0].files.nodes.length };
}

test('#8931 改到超過 100 個檔：往後翻頁讀完，沒動檢查流程就能進包', async () => {
  assert.deepEqual(await readFiles(186), { asked: [0, 100], why: '', seen: 186 });
  assert.deepEqual(await readFiles(205), { asked: [0, 100, 200], why: '', seen: 205 });
  assert.deepEqual((await readFiles(100)).asked, [0]);
});

test('#8931 第 101 個以後才是檢查流程的檔：照樣要人工合', async () => {
  assert.match((await readFiles(186, { flowAt: 150 })).why, BY_HAND);
});

test('#8931 翻頁途中換了版本、檔案數變了，或一直翻到同一頁：不算讀完，照舊當成可能有', async () => {
  for (const odd of [{ moved: sha(2) }, { stuck: true }, { total: 120 }]) {
    const { asked, why, seen } = await readFiles(186, odd);
    assert.deepEqual([asked, seen], [[0, 100], 100]);
    assert.match(why, BY_HAND);
  }
});
