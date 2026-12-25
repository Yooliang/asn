import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, describe, SIZE } from '../collector/pack-lib.mjs';
import { RIDE_LABEL, rideNote } from '../collector/pack-rule.mjs';
import { CAN_ALL, SYNC_FILES } from '../collector/pack-rules.mjs';
import { LABEL, OVERVIEW } from '../collector/queries.mjs';
import { packFacts } from '../collector/release.mjs';
import { cloudWorld } from '../test-helpers/cloud-world.mjs';
import { full, M0, mainCommit, overview, pass, pr, say, sha, world } from '../test-helpers/pack-world.mjs';

const N = 'ASN Node 測試';
const B = 'ASN 後端測試';
const PICKED = full().map((p) => p.number);
const OPENS = new RegExp(`會開一包 ${SIZE} 張：${PICKED.map((n) => `#${n}`).join(' ')}，帶上版號合回 #40`);
const TITLE = 'release: 0.4.16 版號合回主線';
const BOT = 'OWNER';
const CAN = { ...CAN_ALL, releaser: BOT };
const ON = JSON.stringify({ mode: 'on', releaser: BOT });
const user = (login) => ({ __typename: 'User', login });
const checked = (head = sha('a'), login = BOT) => [say(rideNote(head), 3, login)];
const sync = (over = {}) => pr(40, { head: sha('a'), author: user(BOT), headRefName: 'release/sync-0.4.16', title: TITLE, label: RIDE_LABEL, labelBy: BOT, comments: checked(), files: SYNC_FILES, ...over });
const members = (w) => w.state.pack?.prs.map((p) => p.n);
const did = (w, method, re) => w.calls.filter((c) => c.method === method && re.test(c.path));
const landed = (w) => did(w, 'PUT', /merge$/).length;
async function opened(prs, opt = {}) {
  const w = world({ mode: ON, ...opt });
  const p = w.boot();
  await p.round(overview(prs));
  return { w, p, prs };
}

test('#7160 版號合回的 PR 搭包：第一個併，其他照舊，一起進主線', async () => {
  const { w, p, prs } = await opened([sync(), ...full()]);
  assert.deepEqual(members(w), [40, ...PICKED]);
  const merges = did(w, 'POST', /merges$/).map((c) => c.body);
  assert.equal(merges[0].head, sha('a'));
  assert.match(merges[0].commit_message, /^Merge pull request #40: release: 0\.4\.16 版號合回主線\n/);
  const [made] = did(w, 'POST', /\/pulls$/).map((c) => c.body);
  assert.ok(made.body.includes(`- #40（\`${sha('a')}\`）${TITLE}（自動發版檢查過，搭這一包進主線，不算在 ${SIZE} 張裡）\n`));
  await p.round(overview([...prs, w.packNode()]));
  assert.equal(landed(w), 1);
});

test('#7160 湊不滿一包：只有版號那張也不開包', async () => {
  const { w } = await opened([sync(), ...full({ 15: null })]);
  assert.deepEqual([w.writes(), w.pulls.size], [[], 0]);
});

test('#7160 其中一張衝突：版號那張不能拿來湊數，整包收掉', async () => {
  const { w } = await opened([sync(), ...full()], { conflict: [sha(3)] });
  assert.deepEqual([w.pulls.size, w.refs.size, w.state.pack], [0, 0, null]);
});

test('#7160 版號那張不能搭：包照開、不帶它，記錄寫原因', async () => {
  const red = [[N, 'node-test', 'FAILURE'], [B, 'x', 'SUCCESS']];
  const running = [[N, 'node-test', 'run'], [B, 'x', 'SUCCESS']];
  const both = { nodes: [{ name: RIDE_LABEL }, { name: '停發版' }] };
  const cases = [
    [{ isDraft: true }, /跳過 #40：還是草稿/],
    [{ checks: red }, /跳過 #40：檢查沒過/],
    [{ checks: running }, /跳過 #40：檢查還沒跑完/],
    [{ mergeable: 'CONFLICTING' }, /跳過 #40：跟主線衝突/],
    [{ labels: both }, /跳過 #40：掛了「停發版」/],
    [{ files: [...SYNC_FILES, 'app/ui/a.mjs'] }, /跳過 #40：改到版本檔與更新說明以外的檔（app\/ui\/a\.mjs）/],
    [{ labelBy: null }, /跳過 #40：「搭合併包」不是發版帳號貼的、看不到是誰貼的「搭合併包」/],
    [{ labelBy: 'MEMBER' }, /跳過 #40：「搭合併包」不是發版帳號貼的$/m],
    [{ author: user('MEMBER') }, /跳過 #40：不是發版帳號開的$/m],
    [{ comments: [] }, /跳過 #40：發版帳號還沒寫下查過這個版本/],
    [{ comments: checked(sha('b')) }, /跳過 #40：發版帳號還沒寫下查過這個版本/],
    [{ comments: checked(sha('a'), 'MEMBER') }, /跳過 #40：發版帳號還沒寫下查過這個版本/],
    [{ headRefOid: sha('b') }, /跳過 #40：發版帳號還沒寫下查過這個版本/],
  ];
  for (const [over, why] of cases) {
    const { w } = await opened([sync(over), ...full()]);
    assert.deepEqual(members(w), PICKED, String(why));
    assert.ok(w.logs.some((l) => why.test(l)), `${why}\n${w.logs.join('\n')}`);
  }
});

test('#7160 發版帳號貼過標籤、別人拿掉再貼：看最後一次是誰貼的', async () => {
  const labeledBy = (...who) => ({ nodes: who.map((login) => ({ createdAt: null, label: { name: RIDE_LABEL }, actor: user(login), canWrite: true })) });
  const stolen = await opened([sync({ timelineItems: labeledBy(BOT, 'MEMBER') }), ...full()]);
  assert.deepEqual(members(stolen.w), PICKED);
  assert.ok(stolen.w.logs.some((l) => /跳過 #40：「搭合併包」不是發版帳號貼的$/m.test(l)));
  const back = await opened([sync({ timelineItems: labeledBy(BOT, 'MEMBER', BOT) }), ...full()]);
  assert.deepEqual(members(back.w), [40, ...PICKED]);
});

test('#7160 不是版號合回的分支、或從別的倉庫來的：貼了「搭合併包」也不搭', async () => {
  for (const over of [{ headRefName: 'work/40' }, { headRefName: 'release/0.4.16' }, { isCrossRepository: true }]) {
    const { w } = await opened([sync(over), ...full()]);
    assert.deepEqual(members(w), PICKED);
  }
});

test('#7160 版號那張貼的是「可合併」：不當成一般 PR 挑進包', async () => {
  const { w } = await opened([sync({ label: LABEL, labelAt: 0, labelBy: 'MEMBER', comments: [pass(sha('a'), 'asn甲', 1), pass(sha('a'), 'asn乙', 2)] }), ...full()]);
  assert.deepEqual(members(w), PICKED);
});

test('#7160 版號那張併不進去：跳過它，其他照開；同一個版本不再試', async () => {
  const { w } = await opened([sync(), ...full()], { conflict: [sha('a')] });
  assert.deepEqual(members(w), PICKED);
  assert.deepEqual(w.state.conflicts, [{ n: 40, head: sha('a'), main: M0 }]);
  const d = decide({ prs: [sync(), ...full()], commits: [mainCommit(M0)] }, { conflicts: w.state.conflicts }, CAN);
  assert.equal(d.ride, undefined);
});

test('#7160 包開著時版號那張換版、改草稿、拿掉標籤、掛停發版：整包作廢重開', async () => {
  const both = { nodes: [{ name: RIDE_LABEL }, { name: '停發版' }] };
  for (const over of [{ headRefOid: sha('b') }, { isDraft: true }, { label: null }, { labels: both }]) {
    const { w, p } = await opened([sync(), ...full()]);
    await p.round(overview([sync(over), ...full(), w.packNode()]));
    assert.equal(landed(w), 0);
    assert.equal(w.state.pack, null);
    assert.ok(w.logs.some((l) => l.includes('作廢，#40')));
  }
});

test('#7160 狀態檔不見：從包的分支認回全部的合併，版號那張還認得出來', async () => {
  const { w, prs } = await opened([sync(), ...full()]);
  const before = w.state.pack;
  w.state = null;
  const p = w.boot();
  await p.round(overview([...prs, w.packNode({ checks: [[N, 'node-test', 'run']] })]));
  assert.deepEqual([w.state.pack.base, w.state.pack.prs], [M0, before.prs]);
  await p.round(overview([...prs, w.packNode()]));
  assert.equal(landed(w), 1);
});

test('#7160 狀態檔不見、包裡沒有版號：只認一般那幾張，不會把主線最後那個合併也算進來', async () => {
  const { w, prs } = await opened(full());
  w.commits.set(M0, { message: 'Merge pull request #9: 早就在主線裡的', parents: [{ sha: sha(8) }, { sha: sha(9) }] });
  w.state = null;
  await w.boot().round(overview([...prs, w.packNode()]));
  assert.deepEqual([w.state.pack.base, members(w)], [M0, PICKED]);
});

test('#7160 記錄寫得出有帶版號；主控台的包內清單不列版號那張', () => {
  const d = decide({ prs: [sync(), ...full()], commits: [mainCommit(M0)] }, null, CAN);
  assert.match(describe(d), OPENS);
  assert.equal(PICKED.length, SIZE);
  const commit = (n, title) => ({ commit: { message: `Merge pull request #${n}: ${title}`, parents: { nodes: [{ oid: 'x' }, { oid: 'y' }] } } });
  const facts = packFacts({ number: 1, files: { totalCount: 1, nodes: [{ path: 'app/ui/a.mjs' }] }, commits: { nodes: [commit(40, TITLE), commit(11, '甲')] } });
  assert.deepEqual(facts.prs, [{ n: 11, title: '甲' }]);
});

test('#7160 查詢帶得到搭包的 PR', () => {
  assert.ok(OVERVIEW.includes(`labels:["${RIDE_LABEL}"]`));
});

test('#7160 版號那張改到的檔看不完整：不帶', () => {
  const node = sync();
  const d = decide({ prs: [{ ...node, files: { ...node.files, totalCount: 101 } }, ...full()], commits: [mainCommit(M0)] }, null, CAN);
  assert.equal(d.ride, undefined);
  assert.ok(d.skipped.some((x) => x.n === 40 && x.why === '改到的檔看不完整'));
});

test('#7160 沒有設發版帳號：一律不帶版號那張，其他照開', async () => {
  for (const mode of ['on', JSON.stringify({ mode: 'on', releaser: '' }), JSON.stringify({ mode: 'on', releaser: 7 })]) {
    const { w } = await opened([sync(), ...full()], { mode });
    assert.deepEqual(members(w), PICKED);
    assert.ok(w.logs.some((l) => /跳過 #40：沒有設發版帳號，不帶版號那張/.test(l)));
  }
});

test('#7160 發版帳號沒有寫入權：不帶', async () => {
  const { w } = await opened([sync(), ...full()], { roles: { [BOT]: 'read' } });
  assert.ok(!members(w)?.includes(40));
});

test('#7160 還在確認留言的人是不是自己人：這一輪先不帶', () => {
  const d = decide({ prs: [{ ...sync(), unsure: true }, ...full()], commits: [mainCommit(M0)] }, null, CAN);
  assert.equal(d.ride, undefined);
  assert.ok(d.skipped.some((x) => x.n === 40 && x.why === '還在確認留言和貼標籤的人是不是自己人'));
});

test('#7160 線上版：發版帳號從資料庫的開關讀，設了才帶版號那張', async () => {
  for (const [releaser, seen] of [[BOT, OPENS], [null, /跳過 #40：沒有設發版帳號/]]) {
    const c = cloudWorld({ board: 'test', pack: 'on', prs: [sync(), ...full()], tree: { 'collector/control/releaser': releaser } });
    assert.equal(await c.boot()(), 'done');
    assert.ok(c.logs.some((l) => seen.test(l)), c.logs.join('\n'));
  }
});
