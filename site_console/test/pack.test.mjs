import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeMessage, packBody, parseMode } from '../collector/pack-lib.mjs';
import { full, M0, mainCommit, overview, pass, pr, say, sha, TEN, world } from '../test-helpers/pack-world.mjs';

const N = 'ASN Node 測試';
const B = 'ASN 後端測試';
const ten = full();
const REFS = '#11 #12 #13 #14 #15 #16 #17 #18 #19 #20';
const members = (w) => w.state.pack?.prs.map((p) => p.n);
const running = { checks: [[N, 'node-test', 'run'], [B, 'x', 'SUCCESS']] };
const red = { checks: [[N, 'node-test', 'FAILURE'], [B, 'x', 'SUCCESS']] };
const redMain = [mainCommit(M0, { [N]: 'FAILURE' })];

async function opened(prs = ten, opt = {}) {
  const w = world(opt);
  const p = w.boot();
  await p.round(overview(prs));
  return { w, p, prs };
}
const did = (w, method, re) => w.calls.filter((c) => c.method === method && re.test(c.path));
const landed = (w) => did(w, 'PUT', /merge$/).length;
const errors = (w) => w.logs.filter((l) => l.startsWith('ERROR'));


test('挑張：照貼標籤的先後，一包 10 張，沒貼的不挑', async () => {
  const prs = [pr(21, { labelAt: 1 }), ...TEN.map((n) => pr(n, { labelAt: 31 - n })), pr(22, { label: null })];
  const { w } = await opened(prs);
  assert.deepEqual(w.state.pack.prs.map((p) => p.n), [21, 20, 19, 18, 17, 16, 15, 14, 13, 12]);
});

test('挑張：拿不到貼標籤的時間就照編號由小到大', async () => {
  const { w } = await opened([...ten].reverse());
  assert.deepEqual(members(w), TEN);
  assert.equal(did(w, 'POST', /\/pulls$/).length, 1);
});

test('湊滿 10 張才開包：9 張不開、不動 GitHub，記錄寫現在有幾張', async () => {
  const { w } = await opened(full({ 20: null }));
  assert.deepEqual([w.writes(), w.pulls.size], [[], 0]);
  assert.ok(w.logs.some((l) => l.includes('湊滿 10 張才開包，現在能進包的只有 9 張：#11 #12 #13 #14 #15 #16 #17 #18 #19')));
});

test('第 10 張準備好就一次併 10 張，只開一個包 PR', async () => {
  const { w, p } = await opened(full({ 20: null }));
  await p.round(overview(ten));
  assert.deepEqual(members(w), TEN);
  await p.round(overview([...ten, w.packNode(running)]));
  assert.equal(did(w, 'POST', /\/pulls$/).length, 1);
});

test('第 11 張排到下一包；下一包一樣要湊滿 10 張', async () => {
  const { w, p } = await opened([...ten, pr(21)]);
  assert.deepEqual(members(w), TEN);
  assert.ok(w.logs.some((l) => l.includes('跳過 #21：這一包滿 10 張了，等下一包')));
  await p.round(overview([...ten, pr(21), w.packNode()]));
  assert.equal(landed(w), 1);
  w.clock += 60_000;
  await p.round(overview([pr(21)]));
  assert.equal(w.state.pack, null);
  const next = [21, 22, 23, 24, 25, 26, 27, 28, 29, 30];
  await p.round(overview(next.map((n) => pr(n))));
  assert.deepEqual(members(w), next);
});

test('併的時候有一張衝突、湊不滿 10 張：整包收掉不開；下一輪換一張湊滿', async () => {
  const eleven = [...ten, pr(21)];
  const { w, p } = await opened(eleven, { conflict: [sha(3)] });
  assert.deepEqual([w.pulls.size, w.refs.size, w.state.pack], [0, 0, null]);
  assert.deepEqual(w.state.conflicts, [{ n: 13, head: sha(3), main: M0 }]);
  await p.round(overview(eleven));
  assert.deepEqual(members(w), [...TEN.filter((n) => n !== 13), 21]);
});

test('開包：從最新主線開分支、逐張併查過的那個 head、訊息與標題照原格式', async () => {
  const { w } = await opened();
  const [ref] = did(w, 'POST', /git\/refs$/);
  assert.deepEqual(ref.body, { ref: 'refs/heads/pack/auto-20261212-200000', sha: M0 });
  const merges = did(w, 'POST', /merges$/).map((c) => c.body);
  assert.deepEqual(merges.map((m) => [m.base, m.head]), ten.map((n) => ['pack/auto-20261212-200000', n.headRefOid]));
  assert.match(merges[0].commit_message, /^Merge pull request #11: 標題 11\n\nCo-Authored-By: .+$/);
  const [p] = did(w, 'POST', /\/pulls$/).map((c) => c.body);
  assert.equal(p.title, `合併包 auto-20261212-200000： ${REFS}`);
  assert.equal(p.base, 'main');
  assert.equal(w.state.pack.n, 3701);
});

test('開包：衝突過的同一個 head 不再試，換 head 或主線動了才再試', async () => {
  const { w } = await opened(undefined, { conflict: [sha(1)] });
  assert.deepEqual(w.state.conflicts, [{ n: 11, head: sha(1), main: M0 }]);
  const tries = async (list, main = M0) => {
    const x = world({ conflict: [sha(1)], state: { ...w.state, pack: null }, main });
    await x.boot().round(overview(list, [mainCommit(main)]));
    return did(x, 'POST', /merges$/).length;
  };
  assert.equal(await tries(ten), 0);
  assert.equal(await tries(full({ 11: pr(11, { head: sha(7) }) })), 10);
  assert.equal(await tries(ten, sha(9)), 10);
});

test('開包：全部衝突、或全部早就在主線裡，都不開 PR，分支也收掉', async () => {
  for (const opt of [{ conflict: ten.map((n) => n.headRefOid) }, { contained: ten.map((n) => n.headRefOid) }]) {
    const { w } = await opened(ten, opt);
    assert.equal(did(w, 'POST', /\/pulls$/).length, 0);
    assert.equal(w.refs.size, 0);
    assert.equal(w.state.pack, null);
  }
});

test('開包：內容已經在裡面的也算一張，最舊那張也一樣，不會每輪開了又收', async () => {
  for (const contained of [[sha(2)], [sha(1)]]) {
    const { w } = await opened(undefined, { contained });
    assert.deepEqual(members(w), TEN);
    assert.equal(w.pulls.size, 1);
  }
});

test('人工包開著就不開新包，也不碰它；別人的分支取一樣的名字也不會被當成自己的', async () => {
  const manual = pr(3600, { headRefName: 'pack/1212a', label: null });
  assert.deepEqual((await opened([...ten, manual])).w.writes(), []);
  const fork = pr(3601, { headRefName: 'pack/auto-20261212-100000', isCrossRepository: true, label: null });
  const w = world();
  await w.boot().round(overview([...ten, fork]));
  assert.equal(w.state.pack.prs.some((p) => p.n === 3601), false);
  assert.equal(w.pulls.size, 1);
});

test('PR 說明：有每張的編號與完整 head、Closes，各張的「只改一邊」合成一行', () => {
  const body = packBody([
    { n: 11, head: sha(1), title: '甲', body: '說明\r\n只改一邊：電腦沒有這個畫面\r\n', closes: [7, 8] },
    { n: 12, head: sha(2), title: '乙', body: '<!-- 只改一邊：範本裡的說明文字 -->\n- **只改一邊：** 手機才有這顆按鈕', closes: [] },
    { n: 13, head: sha(3), title: '丙', body: '沒有', closes: [] },
  ]);
  assert.ok(body.includes(`- #11（\`${sha(1)}\`）甲`));
  assert.ok(body.includes('Closes #7\nCloses #8\n'));
  assert.ok(body.includes('\n只改一邊：#11 電腦沒有這個畫面；#12 手機才有這顆按鈕\n'));
  assert.equal(body.match(/- \[x\]/g).length, 5);
  assert.ok(!packBody([{ n: 13, head: sha(3), title: '丙', body: '', closes: [] }]).includes('只改一邊'));
});

test('PR 說明與提交說明都不帶對話連結', () => {
  const body = packBody([{ n: 11, head: sha(1), title: '甲', body: '說明', closes: [] }]);
  assert.ok(!/claude\.ai\/code/.test(body), 'PR 說明帶了對話連結');
  assert.ok(!/Claude-Session/.test(body), 'PR 說明帶了 Claude-Session');
  const msg = mergeMessage({ n: 11, title: '甲' });
  assert.ok(!/claude\.ai\/code|Claude-Session/.test(msg), '提交說明帶了對話連結');
});


test('合包：包全過、主線全綠、每張沒變才合，用查過的 head；合完查一次並寄信', async () => {
  const { w, p, prs } = await opened();
  await p.round(overview([...prs, w.packNode(running)]));
  assert.equal(landed(w), 0);
  const head = w.state.pack.head;
  await p.round(overview([...prs, w.packNode()]));
  assert.deepEqual(did(w, 'PUT', /merge$/).map((c) => c.body), [{ merge_method: 'merge', sha: head }]);
  assert.equal(w.state.pack, null);
  assert.equal(w.mails.length, 1);
  assert.ok(w.mails[0].includes(REFS));
  assert.deepEqual(errors(w), []);
});

test('合包：合完有一張沒變成已合併，要記 ERROR', async () => {
  const { w, p, prs } = await opened();
  w.unmerged = 12;
  await p.round(overview([...prs, w.packNode()]));
  assert.match(errors(w).join(), /#12/);
});

test('合包：主線還沒綠不合；紅了不合，只寄一次', async () => {
  const { w, p, prs } = await opened();
  await p.round(overview([...prs, w.packNode()], [mainCommit(M0, { [N]: 'run' })]));
  assert.equal(w.mails.length, 0);
  await p.round(overview([...prs, w.packNode()], redMain));
  await p.round(overview([...prs, w.packNode()], redMain));
  assert.equal(landed(w), 0);
  assert.equal(w.mails.length, 1);
});

test('主線紅了不開新包，只寄一次；綠過之後再紅才再寄', async () => {
  const { w, p } = await opened(ten, {});
  const x = world();
  const q = x.boot();
  await q.round(overview(ten, redMain));
  await q.round(overview(ten, redMain));
  assert.deepEqual(x.writes(), []);
  assert.equal(x.mails.length, 1);
  await q.round(overview([], [mainCommit(M0)]));
  await q.round(overview(ten, redMain));
  assert.equal(x.mails.length, 2);
  assert.ok(w.state.pack && p);
});

test('合包：主線動過就作廢、在新主線上重開（主線要求併到最新才能合），GitHub 說可合併也一樣', async () => {
  const moved = [mainCommit(sha(9))];
  const { w, p, prs } = await opened();
  w.main = sha(9);
  await p.round(overview([...prs, w.packNode()], moved));
  assert.deepEqual([landed(w), w.state.pack, w.pulls.get(3701).state], [0, null, 'closed']);
  await p.round(overview(prs, moved));
  assert.deepEqual([w.state.pack.base, w.state.pack.prs.length], [sha(9), 10]);
});

test('合包：主線動過時檢查還沒跑完也直接作廢', async () => {
  const { w, p, prs } = await opened();
  w.main = sha(9);
  await p.round(overview([...prs, w.packNode(running)], [mainCommit(sha(9))]));
  assert.equal(w.pulls.get(3701).state, 'closed');
});

test('合包：主線沒動、和主線衝突也作廢', async () => {
  const { w, p, prs } = await opened();
  await p.round(overview([...prs, w.packNode({ mergeable: 'CONFLICTING' })]));
  assert.equal(w.pulls.get(3701).state, 'closed');
});

test('合包：Node 與後端測試還沒出現在包上，不能當成全過', async () => {
  const { w, p, prs } = await opened();
  await p.round(overview([...prs, w.packNode({ checks: [[B, 'x', 'SUCCESS']] })]));
  assert.equal(landed(w), 0);
});

test('作廢：換 head、標籤拿掉、新退回、已經關掉；關包、刪自己的分支，下一輪重新挑', async () => {
  const back = say(`${sha(1)}：退回\n審查者：asn丙`, 3);
  const changes = [
    full({ 11: pr(11, { head: sha(7) }) }),
    full({ 11: pr(11, { label: null }) }),
    full({ 11: pr(11, { comments: [pass(sha(1), 'asn甲', 1), pass(sha(1), 'asn乙', 2), back] }) }),
    full({ 11: null }),
  ];
  for (const now of changes) {
    const { w, p } = await opened();
    await p.round(overview([...now, w.packNode()]));
    assert.deepEqual([w.pulls.get(3701).state, w.pulls.get(3701).merged], ['closed', false]);
    assert.equal(w.refs.size, 0);
    assert.equal(w.state.pack, null);
    w.clock += 60_000;
    await p.round(overview(ten));
    assert.equal(w.state.pack.n, 3702);
  }
});

test('包紅了：停住、不合、不開新包，只寄一次；人關掉就重挑', async () => {
  const { w, p, prs } = await opened();
  await p.round(overview([...prs, w.packNode(red)]));
  await p.round(overview([...prs, w.packNode(red)]));
  assert.equal(landed(w), 0);
  assert.equal(w.mails.length, 1);
  assert.match(w.mails[0], new RegExp(`#3701[^]*${REFS}[^]*介面邏輯測試`));
  assert.equal(w.pulls.get(3701).state, 'open');
  await w.boot().round(overview([...prs, w.packNode(red)]));
  assert.equal(w.mails.length, 1);
  w.pulls.set(3701, { ...w.pulls.get(3701), state: 'closed' });
  await p.round(overview(prs));
  assert.equal(w.state.pack, null);
  assert.equal(w.refs.size, 0);
  w.clock += 60_000;
  await p.round(overview(prs));
  assert.equal(w.state.pack.n, 3702);
});

test('包紅了之後人去重跑：還在跑不合，全綠就接著合；被推過別的東西的不會因此放行', async () => {
  const { w, p, prs } = await opened();
  await p.round(overview([...prs, w.packNode(red)]));
  await p.round(overview([...prs, w.packNode({ checks: [[N, 'a', 'run'], [B, 'x', 'SUCCESS']] })]));
  assert.equal(landed(w), 0);
  await w.boot().round(overview([...prs, w.packNode()]));
  assert.equal(landed(w), 1);
  const b = await opened();
  await b.p.round(overview([...b.prs, b.w.packNode({ headRefOid: sha('e') })]));
  await b.p.round(overview([...b.prs, b.w.packNode()]));
  assert.equal(landed(b.w), 0);
});

test('進包之後有人退回，又被一堆留言擠到讀不到：不能合，作廢', async () => {
  const { w, p, prs } = await opened();
  const [first, ...rest] = prs;
  const buried = { ...first, comments: { ...first.comments, totalCount: first.comments.nodes.length + 1 } };
  await p.round(overview([buried, ...rest, w.packNode()]));
  assert.equal(landed(w), 0);
  assert.equal(w.pulls.get(3701).state, 'closed');
});

test('包的檢查被取消：全部跑完才算停住；有人往包的分支推別的東西也停住', async () => {
  const a = await opened();
  await a.p.round(overview([...a.prs, a.w.packNode({ checks: [[N, 'a', 'CANCELLED'], [B, 'x', 'run']] })]));
  assert.equal(a.w.mails.length, 0);
  await a.p.round(overview([...a.prs, a.w.packNode({ checks: [[N, 'a', 'CANCELLED'], [B, 'x', 'SUCCESS']] })]));
  assert.equal(a.w.mails.length, 1);
  const b = await opened();
  await b.p.round(overview([...b.prs, b.w.packNode({ headRefOid: sha('e') })]));
  assert.equal(landed(b.w), 0);
  assert.match(b.w.state.pack.stopped, /別的東西/);
});

test('寄信失敗下一輪再寄，最多三次', async () => {
  let fails = 2;
  const { w, p, prs } = await opened(undefined, { mailFails: () => (fails -= 1) >= 0 });
  for (let i = 0; i < 4; i += 1) await p.round(overview([...prs, w.packNode(red)]));
  assert.equal(w.mails.length, 1);
  const never = await opened(undefined, { mailFails: () => true });
  for (let i = 0; i < 5; i += 1) await never.p.round(overview([...never.prs, never.w.packNode(red)]));
  assert.equal(errors(never.w).length, 3);
});


test('分支好了、PR 沒開成：重開後接著開同一包，不會有兩個', async () => {
  const prs = ten;
  const w = world({ failOn: (m, path) => m === 'POST' && /\/pulls$/.test(path) });
  await w.boot().round(overview(prs));
  assert.equal(w.pulls.size, 0);
  const branch = w.state.pack.branch;
  w.failOn = () => false;
  await w.boot().round(overview(prs));
  assert.deepEqual([...w.pulls.values()].map((x) => x.head.ref), [branch]);
  assert.equal(w.refs.size, 1);
});

test('PR 其實開成了但回覆斷掉：認回來，不會再開一張', async () => {
  const { w, prs } = await opened();
  w.state = { ...w.state, pack: { ...w.state.pack, n: null } };
  await w.boot().round(overview(prs));
  assert.equal(w.pulls.size, 1);
  assert.equal(w.state.pack.n, 3701);
});

test('併到一半斷掉：收掉那支分支，重新開一包', async () => {
  const prs = ten;
  let merges = 0;
  const w = world({ failOn: (m, path) => m === 'DELETE' || (m === 'POST' && /merges$/.test(path) && (merges += 1) === 2) });
  await w.boot().round(overview(prs));
  assert.equal(w.state.pack.phase, 'building');
  w.failOn = () => false;
  w.clock += 60_000;
  const again = w.boot();
  await again.round(overview(prs));
  await again.round(overview(prs));
  assert.equal(w.refs.size, 1);
  assert.deepEqual(members(w), TEN);
  assert.equal(w.pulls.size, 1);
});

test('狀態檔不見：從 GitHub 上開著的 pack/auto-* 認回包與裡面每一張', async () => {
  const { w, prs } = await opened();
  const before = w.state.pack;
  w.state = null;
  const p = w.boot();
  await p.round(overview([...prs, w.packNode(running)]));
  assert.equal(w.pulls.size, 1);
  assert.deepEqual([w.state.pack.n, w.state.pack.base, w.state.pack.prs], [3701, M0, before.prs]);
  await p.round(overview([...prs, w.packNode()]));
  assert.equal(landed(w), 1);
});

test('狀態檔不見、開著的是改成 10 張以前的 5 張包：照樣認回、檢查過就合', async () => {
  const { w, prs } = await opened();
  let fifth = w.state.pack.head;
  for (let i = 0; i < 4; i += 1) fifth = w.commits.get(fifth).parents[0].sha;
  const cut = w.commits.get(fifth);
  w.commits.set(fifth, { ...cut, parents: [{ sha: M0 }, cut.parents[1]] });
  w.state = null;
  const p = w.boot();
  await p.round(overview([...prs, w.packNode(running)]));
  assert.deepEqual([members(w), w.state.pack.base], [TEN.slice(5), M0]);
  await p.round(overview([...prs, w.packNode()]));
  assert.equal(landed(w), 1);
});

test('狀態檔不見、認回來的分支上有不是合併來的提交：停住，不合', async () => {
  const { w, prs } = await opened();
  w.commits.set(sha('e'), { message: '手動多推的', parents: [{ sha: w.state.pack.head }] });
  w.state = null;
  const p = w.boot();
  await p.round(overview([...prs, w.packNode({ headRefOid: sha('e') })]));
  await p.round(overview([...prs, w.packNode({ headRefOid: sha('e') })]));
  assert.equal(landed(w), 0);
  assert.ok(w.state.pack.stopped);
});

test('狀態檔不見、只剩沒開 PR 的分支：刪掉再開，最後只有一包；人工的 pack 分支不刪', async () => {
  const w = world();
  for (const b of ['pack/auto-20261211-010101', 'pack/1212a', 'pack/auto-manual']) w.refs.set(b, sha(5));
  await w.boot().round(overview(ten));
  assert.deepEqual([...w.refs.keys()].sort(), ['pack/1212a', 'pack/auto-20261212-200000', 'pack/auto-manual']);
});

test('合併指令回覆斷掉但其實合成了：下一輪查到已合併，照樣收尾寄信', async () => {
  const { w, p, prs } = await opened();
  w.pulls.set(3701, { ...w.pulls.get(3701), state: 'closed', merged: true });
  await p.round(overview(prs));
  assert.equal(w.state.pack, null);
  assert.equal(w.mails.length, 1);
});

test('剛合完、清單還沒更新：不會把已經合掉的包又認回來', async () => {
  const { w, p, prs } = await opened();
  const old = w.packNode();
  await p.round(overview([...prs, old]));
  await p.round(overview([...prs, old]));
  assert.equal(w.state.pack, null);
  assert.equal(w.mails.length, 1);
});

test('出錯只記 log，不往外丟；連續出錯會隔久一點再試', async () => {
  const w = world({ failOn: () => true });
  const p = w.boot();
  await p.round(overview(ten));
  assert.equal(errors(w).length, 1);
  const n = w.calls.length;
  await p.round(overview(ten));
  assert.equal(w.calls.length, n);
  await world().boot().round(undefined);
});


test('開關：檔案不在、off 都不動；壞掉當 off 並記 ERROR', async () => {
  assert.deepEqual(parseMode(null), { mode: 'off' });
  for (const bad of ['{壞掉', '{"mode":"ON"}', '{"mode":1}', '{}', '[]', 'null', '']) {
    assert.equal(parseMode(bad).mode, 'off', bad);
    assert.ok(parseMode(bad).error, bad);
  }
  for (const mode of [null, 'off', '{壞掉']) {
    const { w } = await opened(ten, { mode });
    assert.deepEqual([w.calls, w.mails, w.state], [[], [], null]);
    assert.equal(errors(w).length, mode === '{壞掉' ? 1 : 0);
  }
});

test('開關：每輪重讀，不用重開', async () => {
  const w = world({ mode: 'off' });
  const p = w.boot();
  await p.round(overview(ten));
  assert.equal(w.pulls.size, 0);
  w.mode = 'on';
  await p.round(overview(ten));
  assert.equal(w.pulls.size, 1);
});

test('plan：開包、合包、作廢、停住、主線紅、認回，全部只寫 log，什麼都不動', async () => {
  const { w, prs } = await opened();
  const cases = [
    [null, overview([...full({ 12: pr(12, { isDraft: true }) }), pr(21)]), /會開[^]*#11[^]*#12[^]*草稿/],
    [null, overview([pr(11)], redMain), /主線/],
    [w.state, overview([...prs, w.packNode()]), /會合/],
    [w.state, overview([pr(12), w.packNode()]), /作廢/],
    [w.state, overview([...prs, w.packNode(red)]), /停住/],
    [w.state, overview(prs), /#3701/],
    [null, overview([...prs, w.packNode()]), /認回/],
  ];
  for (const [state, view, want] of cases) {
    const x = world({ mode: 'plan', state });
    await x.boot().round(view);
    assert.deepEqual([x.writes(), x.mails, x.state], [[], [], state]);
    assert.match(x.logs.join('\n'), want);
  }
});


test('看板：沒有包、關著都回空的；有包給名稱、編號、每張、狀態與停住原因', async () => {
  const { w, p, prs } = await opened();
  assert.equal(await world().boot().look(overview(prs)), null);
  const look = (over, main) => p.look(overview([...prs, w.packNode(over)], main));
  const before = w.writes().length;
  assert.deepEqual(await look(running), { name: 'auto-20261212-200000', n: 3701, prs: TEN, state: 'checking', reason: '' });
  assert.equal((await look({}, [mainCommit(M0, { [N]: 'run' })])).state, 'main');
  assert.equal((await look({})).state, 'ready');
  const stopped = await look(red);
  assert.equal(stopped.state, 'stopped');
  assert.match(stopped.reason, /介面邏輯測試/);
  assert.equal(w.writes().length, before);
  w.mode = 'off';
  assert.equal(await look({}), null);
});

test('看板：細節讀不到時留著上次那一行，也不動手', async () => {
  const { w, p, prs } = await opened();
  const shown = await p.look(overview([...prs, w.packNode(running)]));
  const before = w.writes().length;
  w.failOn = () => true;
  await p.round(overview([...prs, w.packNode()]));
  assert.deepEqual(await p.look(overview([...prs, w.packNode()])), shown);
  assert.equal(w.writes().length, before);
});

test('沒有貼標籤的、也沒有包，就不多問 GitHub', async () => {
  const { w } = await opened([pr(11, { label: null })]);
  assert.deepEqual(w.calls, []);
});
