import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, decide } from '../collector/pack-lib.mjs';
import { whyNot } from '../collector/pack-rules.mjs';
import { readView } from '../collector/pack.mjs';
import { full, M0, mainCommit, overview, pass, pr, say, sha, TEN, world } from '../test-helpers/pack-world.mjs';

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
