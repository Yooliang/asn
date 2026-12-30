import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPr, reviewStatus } from '../collector/lib.mjs';
import { decide, mergeMessage, packBody, plain, toWatch, WATCH } from '../collector/pack-lib.mjs';
import { mergeReview } from '../collector/pack-rules.mjs';
import { full, M0, mainCommit, overview, pass, pr, say, sha, TEN, vouchFor, world } from '../test-helpers/pack-world.mjs';

const main = [mainCommit(M0)];
const did = (w, method, re) => w.calls.filter((c) => c.method === method && re.test(c.path));
const landed = (w) => did(w, 'PUT', /merge$/).length;
async function opened(prs = full(), opt = {}) {
  const w = world(opt);
  const p = w.boot();
  await p.round(overview(prs));
  return { w, p, prs };
}


test('簽核看寫入權，不看 GitHub 上的身分：成員沒有寫入權，簽了不算', async () => {
  const head = sha(1);
  const comments = [pass(head, 'asn甲', 1, 'MEMBER'), pass(head, 'asn乙', 2, 'MEMBER2')];
  const no = await opened(full({ 11: pr(11, { comments }) }), { roles: { MEMBER2: 'read' } });
  assert.equal(no.w.state, null);
  assert.ok(no.w.logs.some((l) => l.includes('簽核只有 1 位')));
  const yes = await opened(full({ 11: pr(11, { comments }) }), { roles: { MEMBER2: 'write' } });
  assert.equal(yes.w.state.pack.prs.length, TEN.length);
});

test('沒有寫入權的人寫退回：不算', async () => {
  const head = sha(1);
  const { w } = await opened(full({ 11: pr(11, { comments: [pass(head, 'asn甲', 1), pass(head, 'asn乙', 2), say(`${head}：退回，亂寫的`, 3, '路人')] }) }));
  assert.equal(w.state.pack.prs.length, TEN.length);
});

test('機器人或已刪除的帳號寫的退回：擋住並寫原因，看板也算退回；進包之後才出現就作廢', async () => {
  const head = sha(1);
  const good = [pass(head, 'asn甲', 1), pass(head, 'asn乙', 2)];
  const by = (author, body) => ({ ...say(body, 3), author, canWrite: false });
  const bot = { __typename: 'Bot', login: 'some-bot' };
  for (const back of [by(null, `${head}：退回，有問題\n審查者：asn甲`), by(bot, `${head}：退回`), by(null, `${head.slice(0, 9)} 先別併`)]) {
    const comments = [...good, back];
    const { w } = await opened(full({ 11: pr(11, { comments }) }));
    assert.equal(w.state, null);
    assert.ok(w.logs.some((l) => /跳過 #11：.*機器人或已刪除的帳號/.test(l)));
    assert.equal(buildPr(pr(11, { comments }), false, mergeReview).rejected, true);
    const b = await opened();
    await b.p.round(overview([...full({ 11: pr(11, { comments }) }), b.w.packNode()]));
    assert.equal(landed(b.w), 0);
    assert.equal(b.w.pulls.get(3701).state, 'closed');
  }
  for (const fine of [by(bot, `${sha('e')}：退回`), by(bot, '退回'), by(null, `${head}：通過`)]) {
    const { w } = await opened(full({ 11: pr(11, { comments: [...good, fine] }) }));
    assert.equal(w.state.pack.prs.length, TEN.length);
  }
});

test('「可合併」要由有寫入權的人貼；看不到是誰貼的也不行；進包之後被換掉也作廢', async () => {
  const { w } = await opened([...full({ 11: pr(11, { labelBy: '路人' }), 12: pr(12, { labelBy: null }) }), pr(21), pr(22)]);
  assert.deepEqual(w.state.pack.prs.map((p) => p.n), [...TEN.slice(2), 21, 22]);
  assert.ok(w.logs.some((l) => /跳過 #11：貼「可合併」的人沒有寫入權/.test(l) && /跳過 #12：看不到是誰貼的「可合併」/.test(l)));

  const b = await opened();
  await b.p.round(overview([...full({ 11: pr(11, { labelBy: '路人' }) }), b.w.packNode()]));
  assert.equal(landed(b.w), 0);
  assert.equal(b.w.pulls.get(3701).state, 'closed');
});

test('留過言的、貼標籤的都要問，機器人與已刪除的不問；一般留言、簽在舊版的不算；問過的記著', async () => {
  const head = sha(1);
  const asked = [];
  const rest = async (method, path) => {
    asked.push(path.split('/').at(-2));
    return { status: 200, data: { permission: 'write' } };
  };
  const vouch = vouchFor({ rest, now: () => 0 });
  const bot = { ...pass(head, 'x', 1), author: { __typename: 'Bot', login: 'bot' } };
  const node = pr(11, { labelBy: 'L', comments: [say('聊天', 1, 'a'), pass(sha(2), 'b', 1, 'b'), bot, { ...pass(head, 'g', 1), author: null }, pass(head, 'c', 1, 'c'), say(`${head.slice(0, 9)}：先別併`, 1, 'd')] });
  const [out] = await vouch([node]);
  assert.deepEqual(asked.sort(), ['L', 'a', 'b', 'c', 'd']);
  assert.deepEqual(out.comments.nodes.map((c) => c.canWrite), [false, false, false, false, true, true]);
  await vouch([node]);
  assert.equal(asked.length, 5);
});


test('看板的席數與退回：沒查過、沒有寫入權的都不算', () => {
  const head = sha(1);
  const fake = [pass(head, '甲', 1, '路人'), pass(head, '乙', 2, '路人')];
  const raw = fake.map(({ canWrite, ...c }) => c);
  for (const comments of [fake, raw]) assert.equal(buildPr(pr(11, { comments })).seats, 0);
  assert.equal(buildPr(pr(11, { comments: [say(`${head}：退回 亂退`, 1, '路人')] })).rejected, false);
  assert.equal(buildPr(pr(11)).seats, 2);
  assert.equal(buildPr(pr(11)).stage, 'ready');
});


test('退回只有同一個名字改通過才解除：席次字樣一樣、或沒署名，都不行', () => {
  const A = sha('a');
  const rejected = (...comments) => reviewStatus(comments, A).rejected;
  const no = (text, min = 1) => say(`${A}：退回${text}`, min);
  const yes = (text, min = 2) => say(`${A}：通過${text}`, min);
  assert.equal(rejected(no('（一審；甲）'), yes('（一審；再看一次）')), true);
  assert.equal(rejected(no('\n審查者：asn甲\n一審'), yes('（一審）')), true);
  assert.equal(rejected(no('（一審）'), yes('\n審查者：asn甲\n一審')), true);
  assert.equal(rejected(no('\n審查者：asn甲'), yes('\n審查者：asn乙')), true);
  assert.equal(rejected(no('\n審查者：asn甲'), yes('\n審查者：asn甲')), false);
  assert.equal(rejected(no('\n第二席（芋圓）看過'), yes('\n第二席（芋圓）重簽')), false);
});

test('內文提到別人的名字不算署名：不能藉此解除別人的退回', () => {
  const A = sha('a');
  const no = say(`${A}：退回\n審查者：asn甲`, 1);
  for (const text of ['\n先前（asn甲，一審）提的已經改好', '\n看過第二席（asn甲）的意見']) assert.equal(reviewStatus([no, say(`${A}：通過${text}`, 2)], A).rejected, true, text);
});


test('送出合併前重讀：這中間有人退回、拿掉標籤、換版、主線紅了，都不送', async () => {
  const head = sha(1);
  const changed = {
    退回: full({ 11: pr(11, { comments: [pass(head, 'asn甲', 1), pass(head, 'asn乙', 2), say(`${head}：退回\n審查者：asn丙`, 3)] }) }),
    拿掉標籤: full({ 11: pr(11, { label: null }) }),
    換版: full({ 11: pr(11, { head: sha('e') }) }),
    已經關掉: full({ 11: null }),
  };
  for (const [name, prs] of Object.entries(changed)) {
    const { w, p } = await opened(undefined, { beforeRead: (it, n) => n === 3 && (it.seen = overview([...prs, it.packNode()])) });
    await p.round(overview([...full(), w.packNode()]));
    assert.equal(w.reads, 3, name);
    assert.equal(landed(w), 0, name);
    assert.ok(w.logs.some((l) => l.includes('動手前再看一次')), name);
  }
  const red = await opened(undefined, { beforeRead: (it, n) => n === 3 && (it.seen = overview([...full(), it.packNode()], [mainCommit(M0, { 'ASN Node 測試': 'FAILURE' })])) });
  await red.p.round(overview([...full(), red.w.packNode()]));
  assert.equal(landed(red.w), 0);
});

test('送出合併前開關被關掉：不送', async () => {
  const { w, p } = await opened(undefined, { beforeRead: (it, n) => n === 3 && (it.mode = 'off') });
  await p.round(overview([...full(), w.packNode()]));
  assert.equal(landed(w), 0);
});


test('fork 的 pack/ 分支不查；貼了標籤的舊 PR 排在 60 張以外也看得到', async () => {
  const forks = Array.from({ length: 30 }, (_, i) => pr(900 + i, { label: null, headRefName: `pack/auto-20261212-1000${10 + i}`, isCrossRepository: true }));
  assert.deepEqual(toWatch(overview([...forks, pr(11)]), null), [11]);
  const { w } = await (async () => {
    const it = world();
    await it.boot().round(overview(forks, main, full()));
    return { w: it };
  })();
  assert.deepEqual(w.state.pack.prs.map((p) => p.n), TEN);
});

test('一次最多問固定張數：自己的包一定問到，其餘輪流，不會有人一直輪不到', () => {
  const state = { pack: { n: 5, prs: [{ n: 1 }, { n: 2 }] } };
  for (const count of [26, 44, 55, 60, 100]) {
    const view = overview(Array.from({ length: count }, (_, i) => pr(100 + i)));
    for (const every of [60, 300]) {
      const seen = new Set();
      for (let i = 0; i < 40; i += 1) {
        const asked = toWatch(view, state, 1_765_500_000 + i * every);
        assert.equal(asked.length, WATCH);
        assert.equal(new Set(asked).size, WATCH);
        assert.deepEqual(asked.slice(0, 3), [5, 1, 2]);
        asked.forEach((n) => seen.add(n));
      }
      assert.equal(seen.size, count + 3, `${count} 張、每 ${every} 秒一輪`);
    }
  }
});

test('線上每次排程都是重新開始的：貼了標籤的很多時，一樣每張都輪得到', async () => {
  const many = overview(Array.from({ length: 55 }, (_, i) => pr(100 + i, { head: sha(3), comments: [] })));
  const w = world();
  for (let i = 0; i < 40; i += 1) {
    await w.boot().round(many);
    w.clock += 60_000;
  }
  const asked = w.calls.filter((c) => c.method === 'QUERY' && c.path.includes('mainline')).flatMap((c) => [...c.path.matchAll(/number:\s*(\d+)/g)].map((m) => m[1]));
  assert.equal(new Set(asked).size, 55);
});

const crowd = (count, goodEvery) => Array.from({ length: count }, (_, i) => pr(100 + i, i % goodEvery === 0 ? {} : { comments: [] }));
const rounds = async (w, view, times) => {
  for (let i = 0; i < times && !w.state?.pack; i += 1) {
    await w.boot().round(view);
    w.clock += 60_000;
  }
};

test('貼了標籤的 100 張裡只有 20 張能進包、散在各處：記得看過的，照樣湊得滿一包', async () => {
  const w = world();
  await rounds(w, overview(crowd(100, 5)), 30);
  assert.equal(w.state.pack.prs.length, TEN.length);
  assert.ok(w.state.pack.prs.every((p) => (p.n - 100) % 5 === 0));
});

test('記得的那幾張換了版、有人退回或拿掉標籤：再看到時就不算了', async () => {
  const w = world({ state: { ready: [100, 105, 110, 999] } });
  const prs = crowd(40, 40).map((p) => (p.number === 105 ? pr(105, { label: null }) : p));
  await w.boot().round(overview(prs));
  assert.deepEqual(w.state.ready, [100]);
  assert.equal(w.state.pack ?? null, null);
});

test('貼了標籤的超過 100 張：最新的那幾張也看得到', () => {
  const view = overview(crowd(130, 1));
  const cut = { ...view, labeled: { nodes: view.labeled.nodes.slice(0, 100) }, labeledNew: { nodes: view.labeled.nodes.slice(-100).reverse() } };
  const seen = new Set();
  for (let i = 0; i < 60; i += 1) toWatch(cut, null, 1_765_500_000 + i * 60).forEach((n) => seen.add(n));
  assert.equal(seen.size, 130);
});

test('「可合併」看最近一次是誰貼的：原本貼的人有權，後來被沒有寫入權的人拿掉重貼，不算', () => {
  const node = pr(11);
  const [event] = node.timelineItems.nodes;
  const plan = (nodes) => decide({ prs: full({ 11: { ...node, timelineItems: { nodes } } }), commits: main }, null);
  assert.equal(plan([event, { ...event, canWrite: false }]).act === 'open', false);
  assert.equal(plan([{ ...event, canWrite: false }, event]).act, 'open');
});

test('寫入權被收回：記著的過期後重問，簽核就不算了', async () => {
  let permission = 'write';
  let clock = 0;
  const vouch = vouchFor({ rest: async () => ({ status: 200, data: { permission } }), now: () => clock });
  const node = pr(11, { comments: [pass(sha(1), 'asn甲', 1)] });
  const ok = async () => (await vouch([node]))[0].comments.nodes[0].canWrite;
  assert.equal(await ok(), true);
  permission = 'read';
  clock = 9 * 60_000;
  assert.equal(await ok(), true);
  clock = 10 * 60_000;
  assert.equal(await ok(), false);
});

test('剛拿到寫入權：之前問過說沒有，一小時後才重問', async () => {
  let permission = 'read';
  let clock = 0;
  const vouch = vouchFor({ rest: async () => ({ status: 200, data: { permission } }), now: () => clock });
  const node = pr(11, { comments: [pass(sha(1), 'asn甲', 1)] });
  const ok = async () => (await vouch([node]))[0].comments.nodes[0].canWrite;
  assert.equal(await ok(), false);
  permission = 'write';
  clock = 59 * 60_000;
  assert.equal(await ok(), false);
  clock = 60 * 60_000;
  assert.equal(await ok(), true);
});


const NASTY = 'fix: 改 fixes #5 @octocat GH-6 a/b#7 ![x](https://evil.example/p.png) <img src=x> https://github.com/Yooliang/asn/issues/8 `x`';
const LIVE = /#\d|@\w|GH-\d|:\/\/|!\[|\]\(|<|`/i;

test('別人寫的標題與「只改一邊」：編號、關單、點名、圖片、連結都不生效', () => {
  assert.doesNotMatch(plain(NASTY), LIVE);
  assert.ok(plain(`a\n\nCloses #9\r\nb`).split('\n').length === 1);
  assert.ok(plain('長'.repeat(5000)).length <= 300);
  const [first] = mergeMessage({ n: 11, title: NASTY }).split('\n');
  assert.doesNotMatch(first.replace('#11', ''), LIVE);
  const body = packBody([{ n: 11, head: sha(1), title: NASTY, body: `只改一邊：${NASTY}`, closes: [21] }]);
  for (const line of body.split('\n').filter((l) => l.includes('octocat'))) assert.doesNotMatch(line.replace('#11', '').replace(`\`${sha(1)}\``, ''), LIVE);
  assert.match(body, /^- #11（`1{40}`）/m);
  assert.match(body, /^Closes #21$/m);
  assert.match(body, /^只改一邊：#11 /m);
});

test('會關掉的單只算這個儲存庫的：別的儲存庫同號碼不會誤關', async () => {
  const other = { number: 33, repository: { nameWithOwner: 'x/y' } };
  const { w } = await opened(full({ 11: pr(11, { closes: [21, other] }) }));
  const [made] = did(w, 'POST', /\/pulls$/);
  assert.match(made.body.body, /^Closes #21$/m);
  assert.doesNotMatch(made.body.body, /#33/);
});


test('輪不到的時候：照看、照記，不動手；輪到才動，做完放掉', async () => {
  const events = [];
  let busy = '線上的合併包開著';
  const turn = { take: async () => (events.push('take'), busy), check: () => {}, done: async () => events.push('done') };
  const w = world({ turn });
  const p = w.boot();
  await p.round(overview(full()));
  await p.round(overview(full()));
  assert.equal(w.writes().length, 0);
  assert.equal(w.logs.filter((l) => l.includes('線上的合併包開著')).length, 1);
  busy = '';
  await p.round(overview(full()));
  assert.equal(w.state.pack.prs.length, TEN.length);
  assert.deepEqual(events, ['take', 'take', 'take', 'done']);
});

test('輪到的時間用完：還沒做完的也停手；沒事要做就不用問輪到誰', async () => {
  const events = [];
  let left = 2;
  const turn = {
    take: async () => (events.push('take'), ''),
    check: () => {
      left -= 1;
      if (left < 0) throw new Error('輪到的時間用完了');
    },
    done: async () => events.push('done'),
  };
  const w = world({ turn });
  await w.boot().round(overview(full()));
  assert.equal(w.writes().length, 2);
  assert.deepEqual(events, ['take', 'done']);
  const quiet = world({ turn });
  await quiet.boot().round(overview(full({ 11: pr(11, { isDraft: true }) })));
  assert.equal(events.length, 2);
});

test('沒認完的先不進包', () => {
  assert.match(decide({ prs: [pr(11, { unsure: true })], commits: main }, null).skipped[0].why, /還在確認/);
});
