import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudWorld, PEM, reply, T0 } from '../test-helpers/cloud-world.mjs';
import { full, M0, mainCommit, pass, pr, sha, TEN } from '../test-helpers/pack-world.mjs';

const busy = [{ id: 1, name: 'ASN Node 測試', event: 'push', status: 'in_progress', head_branch: 'main', head_sha: M0, created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(), check_suite_node_id: 's', pull_requests: [] }];
const errors = (c) => c.logs.filter((l) => l.startsWith('ERROR'));

test('看板關著或沒設定過：什麼都不讀、不寫、不碰金鑰', async () => {
  for (const board of ['off', null, '亂寫']) {
    const c = cloudWorld({ board, pack: 'on', prs: full() });
    assert.equal(await c.boot()(), 'off');
    assert.equal(c.requests.length + c.db.writes.length + c.secretReads, 0);
  }
});

test('還沒有 GitHub App：不動，說一次就好', async () => {
  const c = cloudWorld({ app: null });
  const tick = c.boot();
  assert.equal(await tick(), 'off');
  await tick();
  assert.equal(c.requests.length, 0);
  assert.equal(c.logs.length, 1);
});

test('看板照原本的位置與格式送，私有的東西不會混進去', async () => {
  const c = cloudWorld({ prs: full() });
  assert.equal(await c.boot()(), 'done');
  const shown = c.db.data.get('console');
  assert.deepEqual(Object.keys(shown).sort(), ['hour', 'main', 'now', 'older', 'pack', 'progress', 'progressAt', 'prs', 'quota', 'release', 'releaseAt', 'updatedAt']);
  assert.deepEqual(shown.updatedAt, { '.sv': 'timestamp' });
  assert.ok([...c.db.data.keys()].every((k) => k === 'console' || k.startsWith('collector/')));
});

test('舊版還剩幾張：跑一輪就送到看板；都沒有了就不送這個欄位', async () => {
  const shown = async (versions) => {
    const c = cloudWorld({ versions });
    assert.equal(await c.boot()(), 'done');
    return c.db.data.get('console').progress;
  };
  assert.deepEqual((await shown({ '0.4': 36, '0.5': 201, '0.6': 187 })).older, [{ version: '0.4', n: 36 }]);
  assert.equal('older' in (await shown({ '0.4': 0, '0.5': 201 })), false);
});

test('試跑：照讀、記下會怎麼做，但不送看板；合併包寫 on 也只試算', async () => {
  const c = cloudWorld({ board: 'test', pack: 'on', prs: full() });
  assert.equal(await c.boot()(), 'done');
  assert.equal(c.db.data.has('console'), false);
  assert.equal(c.changed().length, 0);
  assert.ok(c.logs.some((l) => l.includes('（試算）會開一包 10 張')));
});

test('合併包開到一半有人關掉：動手前會再看一次開關', async () => {
  const c = cloudWorld({ pack: 'on', prs: full() });
  const update = c.db.update;
  c.db.update = async (...args) => {
    await update(...args);
    c.db.data.set('collector/control/pack', 'off');
  };
  await c.boot()();
  assert.equal(c.changed().length, 0);
});


test('鎖：別人拿著就不做；過期了就接手；做完會放掉，別人的鎖不碰', async () => {
  const c = cloudWorld();
  await c.db.set('collector/lock', { id: 'two', until: c.clock + 60_000 });
  assert.equal(await c.boot()(), 'busy');
  assert.equal(c.requests.length, 0);
  assert.equal(c.db.data.get('collector/lock').id, 'two');
  c.later(2);
  assert.equal(await c.boot()(), 'done');
  assert.equal(c.db.data.has('collector/lock'), false);
});

test('跑太久、鎖已經被別人接手：收尾時不會把別人的鎖放掉', async () => {
  const c = cloudWorld();
  const update = c.db.update;
  c.db.update = async (...args) => {
    await update(...args);
    c.db.data.set('collector/lock', { id: 'two', until: c.clock + 60_000 });
  };
  await c.boot()();
  assert.equal(c.db.data.get('collector/lock').id, 'two');
});

test('鎖比一輪最久能動手的時間長', async () => {
  const c = cloudWorld();
  let until = 0;
  const swap = c.db.swap;
  c.db.swap = async (path, fn) => {
    const ok = await swap(path, fn);
    until ||= c.db.data.get(path)?.until;
    return ok;
  };
  await c.boot()();
  assert.equal(until - T0, 360_000);
});

test('拖太久就不准再動手，也不覆蓋別人的狀態', async () => {
  const c = cloudWorld({ pack: 'on', prs: full() });
  c.slow = 14_000;
  await c.boot()();
  assert.ok(c.changed().length > 0);
  assert.ok(c.changed().every((r) => r.at - T0 <= 240_000));
  assert.equal(c.did('POST', /\/pulls$/).length, 0);
  assert.ok(errors(c).some((l) => l.includes('太久')));
});

test('同一個程序上一輪還沒結束：這一輪不做，也不會把上一輪的期限往後延', async () => {
  const c = cloudWorld();
  const tick = c.boot();
  const [a, b] = await Promise.all([tick(), tick()]);
  assert.deepEqual([a, b].sort(), ['busy', 'done']);
});


test('沒事做時放慢：4 分鐘內的都略過；有東西在跑就每分鐘做', async () => {
  const idle = cloudWorld();
  const tick = idle.boot();
  const got = [];
  for (let i = 0; i < 5; i += 1) {
    got.push(await tick());
    idle.later(1);
  }
  assert.deepEqual(got, ['done', 'idle', 'idle', 'idle', 'done']);

  const c = cloudWorld({ runs: busy });
  const again = c.boot();
  assert.equal(await again(), 'done');
  c.later(1);
  assert.equal(await again(), 'done');
});

test('只送有變的；換了新的程序也記得送過什麼；隔太久沒跑就整份重送', async () => {
  const c = cloudWorld({ runs: busy, prs: full() });
  const sent = [];
  const update = c.db.update;
  c.db.update = (path, values) => {
    sent.push(Object.keys(values));
    return update(path, values);
  };
  await c.boot('one')();
  c.later(1);
  await c.boot('two')();
  assert.ok(sent[0].includes('prs'));
  assert.ok(!sent[1].includes('prs') && sent[1].includes('updatedAt'));
  c.later(20);
  await c.boot('three')();
  assert.ok(sent[2].includes('prs'));
});

test('#6945 一小時打超過 560 次、GitHub 的額度還夠：每分鐘照做，不會停', async () => {
  const c = cloudWorld({ runs: busy });
  for (let i = 0; i < 59; i += 1) {
    assert.equal(await c.boot(`p${i}`)(), 'done', `第 ${i} 分鐘`);
    c.later(1);
  }
  assert.ok(c.requests.length > 560, `打了 ${c.requests.length} 次`);
  assert.deepEqual(errors(c), []);
  assert.match(c.logs.at(-1), /額度剩 GraphQL \d+\/5000、REST \d+\/5000$/);
});

const usedUp = (kind, left, min = 30) => ({ graphql: { left: 5000, reset: T0 + 3600_000 }, core: { left: 5000, reset: T0 + 3600_000 }, [kind]: { left, reset: T0 + min * 60_000 } });

test('#6945 剩下的額度撐不到重置：自動拉長間隔，最長 3 分鐘；重置之後回到每分鐘', async () => {
  const c = cloudWorld({ runs: busy });
  c.quota = usedUp('core', 640);
  const rounds = [];
  for (let i = 0; i < 40; i += 1) {
    if ((await c.boot(`p${i}`)()) === 'done') rounds.push(i);
    c.later(1);
  }
  const gaps = rounds.slice(1).map((m, i) => m - rounds[i]);
  const before = gaps.filter((_, i) => rounds[i + 1] < 30);
  assert.ok(before.some((g) => g > 1) && gaps.every((g) => g <= 3), gaps.join());
  assert.deepEqual(gaps.slice(-5), [1, 1, 1, 1, 1]);
  assert.deepEqual(errors(c), []);
});

test('#6945 額度低於一成：不抓檢查清單和進度，看板標額度不足；包照開、照合；重置後恢復', async () => {
  for (const kind of ['core', 'graphql']) {
    const c = cloudWorld({ pack: 'on', runs: busy, prs: full() });
    c.quota = usedUp(kind, 450);
    await c.boot('讀到額度')();
    const lists = () => c.did('GET', /actions\/runs|compare/).length + c.requests.filter((r) => /milestone\(|refs\/tags|CheckSuite\{id/.test(r.body?.query ?? '')).length;
    const seen = lists();
    assert.equal(c.packState().n, 3701);
    c.prs = [...full(), c.gh.packNode()];
    c.later(3);
    assert.equal(await c.boot('額度不足')(), 'done');
    assert.equal(lists(), seen);
    assert.equal(c.did('PUT', /pulls\/3701\/merge$/).length, 1);
    assert.deepEqual(c.db.data.get('console').quota, { shortUntil: c.quota[kind].reset });
    assert.ok(c.logs.some((l) => l.includes('額度不足，只做合併要用的查詢')));
    c.later(30);
    assert.equal(await c.boot('重置後')(), 'done');
    assert.ok(lists() > seen);
    assert.equal(c.db.data.get('console').quota, null);
    assert.deepEqual(errors(c), []);
  }
});

test('#6945 額度用到 0、或 GitHub 叫我們等：換了新的程序也記得，時間到之前一次都不送', async () => {
  const c = cloudWorld({ runs: busy });
  c.quota = usedUp('graphql', 3, 10);
  await c.boot('a')();
  c.quota.graphql.left = 1;
  c.later(5);
  await c.boot('b')();
  const asked = () => c.requests.filter((r) => r.path === '/graphql').length;
  const seen = asked();
  c.later(3);
  assert.equal(await c.boot('c')(), 'failed');
  assert.equal(asked(), seen);
  assert.ok(errors(c).some((l) => l.includes('GraphQL 額度用完了，20:10 恢復')));
  c.later(4);
  assert.equal(await c.boot('d')(), 'done');

  const w = cloudWorld({ runs: busy });
  const real = w.fetch;
  w.fetch = async (url, options) => (String(url).endsWith('/graphql') ? reply(403, { message: 'secondary rate limit' }, { 'retry-after': '300' }) : real(url, options));
  assert.equal(await w.boot('a')(), 'failed');
  w.fetch = real;
  const before = w.requests.length;
  w.later(3);
  assert.equal(await w.boot('b')(), 'failed');
  assert.equal(w.requests.length, before);
  w.later(3);
  assert.equal(await w.boot('c')(), 'done');
});

test('連不上：記錯、看板停在上一份、慢慢退，恢復後照常', async () => {
  const c = cloudWorld();
  const tick = c.boot();
  c.down = true;
  assert.equal(await tick(), 'failed');
  assert.equal(c.db.data.has('console'), false);
  assert.equal(c.db.data.has('collector/lock'), false);
  c.later(1);
  assert.equal(await tick(), 'failed');
  c.later(1);
  assert.equal(await tick(), 'idle');
  c.down = false;
  c.later(1);
  assert.equal(await tick(), 'done');
});


test('整段走完：開包、檢查、合進主線，每一步都換一個新的程序', async () => {
  const c = cloudWorld({ pack: 'on', runs: busy, prs: full() });
  await c.boot('a')();
  assert.equal(c.packState().n, 3701);
  assert.deepEqual(c.packState().prs.map((p) => p.n), TEN);
  c.prs = [...full(), c.gh.packNode()];
  c.later(1);
  await c.boot('b')();
  assert.equal(c.did('PUT', /pulls\/3701\/merge$/).length, 1);
  assert.equal(c.packState(), null);
  assert.deepEqual(c.did('POST', /comments$/).map((r) => r.path), ['/repos/Yooliang/asn/issues/3701/comments']);
  assert.deepEqual(errors(c), []);
});

test('開包開到一半程序沒了：新的程序收掉殘留重來，不會多開', async () => {
  const c = cloudWorld({ pack: 'on', runs: busy, prs: full(), failOn: (m, p) => m === 'POST' && /\/pulls$/.test(p) && c.breaking });
  c.breaking = true;
  await c.boot('a')();
  assert.equal(c.packState().phase, 'ready');
  c.breaking = false;
  c.later(1);
  await c.boot('b')();
  assert.equal(c.gh.pulls.size, 1);
  assert.equal(c.packState().n, 3701);
});

test('工作機開著的包會被認回，不會另外再開一包', async () => {
  const c = cloudWorld({ pack: 'on', runs: busy, prs: full() });
  await c.boot('a')();
  c.db.data.delete('collector/pack');
  c.prs = [...full(), c.gh.packNode()];
  c.later(1);
  await c.boot('b')();
  assert.deepEqual(c.packState().prs.map((p) => p.n), TEN);
  assert.equal(c.gh.pulls.size, 1);
});

test('工作機舉著手：線上照送看板，合併包先不動；手放下或過期就接手', async () => {
  const c = cloudWorld({ pack: 'on', runs: busy, prs: full() });
  await c.db.set('collector/hand/local', { id: '工作機', at: c.clock - 10 * 60_000 + 90_000 });
  const tick = c.boot();
  assert.equal(await tick(), 'done');
  assert.equal(c.changed().length, 0);
  assert.ok(c.db.data.has('console'));
  assert.ok(c.logs.some((l) => l.includes('先不動手：工作機還在動手')));
  c.later(2);
  await tick();
  assert.equal(c.gh.pulls.size, 1);
});

test('改到檢查流程的那張不進包，寫明要人工合', async () => {
  const c = cloudWorld({ pack: 'on', prs: [...full({ 12: pr(12, { files: ['.github/workflows/a.yml'] }) }), pr(21)] });
  await c.boot()();
  assert.deepEqual(c.packState().prs.map((p) => p.n), [...TEN.filter((n) => n !== 12), 21]);
  assert.ok(c.logs.some((l) => l.includes('跳過 #12：這張要人工合')));
});

test('停住的通知留在那張包 PR；主線紅只記下來，不留言', async () => {
  const c = cloudWorld({ pack: 'on', runs: busy, prs: full() });
  await c.boot('a')();
  c.prs = [...full(), c.gh.packNode({ headRefOid: sha('e') })];
  c.later(1);
  await c.boot('b')();
  const [comment, ...more] = c.did('POST', /comments$/);
  assert.equal(comment.path, '/repos/Yooliang/asn/issues/3701/comments');
  assert.match(comment.body.body, /停住/);
  assert.equal(more.length, 0);

  const red = cloudWorld({ pack: 'on', prs: full(), main: [mainCommit(M0, { 'ASN Node 測試': 'FAILURE' })] });
  await red.boot()();
  assert.equal(red.changed().length, 0);
  assert.ok(red.logs.some((l) => l.includes('主線紅了')));
});

test('線上看不到組織成員身分：用對儲存庫有沒有寫入權來認，路人與機器人不算', async () => {
  const head = sha(1);
  const by = (login, type, min) => ({ ...pass(head, login, min), author: { __typename: type, login } });
  const c = cloudWorld({ pack: 'on', prs: full({ 11: pr(11, { head, comments: [by('甲', 'User', 1), by('乙', 'User', 2)] }) }) });
  c.roles = { 甲: 'write', 乙: 'read' };
  await c.boot()();
  assert.equal(c.packState(), null);
  assert.ok(c.logs.some((l) => l.includes('簽核只有 1 位')));

  const ok = cloudWorld({ pack: 'on', prs: c.prs });
  ok.roles = { 甲: 'write', 乙: 'admin' };
  await ok.boot()();
  assert.equal(ok.packState().prs.length, TEN.length);

  const bot = cloudWorld({ pack: 'on', prs: full({ 11: pr(11, { head, comments: [by('甲', 'User', 1), by('乙', 'Bot', 2)] }) }) });
  bot.roles = ok.roles;
  await bot.boot()();
  assert.equal(bot.packState(), null);
});


function permission(c, status, body) {
  const real = c.fetch;
  c.fetch = async (url, options) => (String(url).includes('/collaborators/') ? reply(status, body) : real(url, options));
  return c;
}
const probes = (c) => c.logs.filter((l) => l.includes('權限查詢'));

test('問不到寫入權：看板照送、席數當零並記錯；合併包不動手', async () => {
  const c = permission(cloudWorld({ pack: 'on', prs: full() }), 500, { message: 'boom' });
  assert.equal(await c.boot()(), 'done');
  const { prs } = c.db.data.get('console');
  assert.deepEqual(prs.map((p) => [p.n, p.seats, p.rejected]), TEN.map((n) => [n, 0, false]));
  assert.ok(errors(c).some((l) => l.includes('看板') && l.includes('500')));
  assert.equal(c.changed().length, 0);
  assert.equal(c.packState(), null);
});

test('啟動後第一輪：拿設定裡那個帳號實際問一次，記一行；同一個程序不再問', async () => {
  const c = cloudWorld({ runs: busy });
  const tick = c.boot();
  await tick();
  c.later(1);
  await tick();
  assert.equal(c.did('GET', /\/collaborators\/MEMBER\/permission$/).length, 1);
  assert.equal(probes(c).length, 1);
  assert.match(probes(c)[0], /^INFO .*MEMBER/);
});

test('試問的結果不對：講得出是 App 權限不夠、問太多次、帳號不對，還是沒設定；看板照送', async () => {
  const cases = [
    [403, { message: 'Resource not accessible by integration' }, /GitHub App 的權限不夠/],
    [403, { message: 'API rate limit exceeded for installation' }, /太多次/],
    [404, { message: 'Not Found' }, /404/],
    [200, { permission: 'read' }, /沒有寫入權/],
  ];
  for (const [status, body, says] of cases) {
    const c = permission(cloudWorld(), status, body);
    assert.equal(await c.boot()(), 'done');
    assert.match(probes(c).join('\n'), says);
    assert.match(probes(c)[0], /^ERROR/);
    assert.ok(c.db.data.has('console'));
  }
  assert.ok(!probes(permission(cloudWorld(), 403, { message: 'API rate limit exceeded' })).some((l) => l.includes('權限不夠')));
  const none = cloudWorld({ tree: { 'collector/control/writer': null } });
  assert.equal(await none.boot()(), 'done');
  assert.match(probes(none)[0], /^ERROR .*collector\/control\/writer/);
  assert.equal(none.did('GET', /collaborators/).length, 0);
});

test('線上的鐘跟資料庫差太多：看板照送，合併包不動手並記錯', async () => {
  const c = cloudWorld({ pack: 'on', prs: full() });
  c.db.now = () => c.clock - 5 * 60_000;
  assert.equal(await c.boot()(), 'done');
  assert.equal(c.changed().length, 0);
  assert.ok(errors(c).some((l) => l.includes('時鐘')));
  assert.ok(c.db.data.has('console'));
});


test('私鑰與權杖不會進資料庫、log 或送去 GitHub 以外的地方', async () => {
  const c = cloudWorld({ pack: 'on', runs: busy, prs: full() });
  await c.boot()();
  const kept = JSON.stringify([[...c.db.data], c.logs]);
  assert.ok(!kept.includes('token-1') && !kept.includes('PRIVATE KEY') && !kept.includes(PEM.split('\n')[1]));
  assert.ok(c.requests.every((r) => r.host === 'api.github.com'));
  assert.ok(!JSON.stringify(c.requests).includes('PRIVATE KEY'));
});

test('合併包的狀態壞掉：記錯，改從 GitHub 認回，不當機', async () => {
  const c = cloudWorld({ tree: { 'collector/pack': '{壞掉' } });
  assert.equal(await c.boot()(), 'done');
  assert.ok(errors(c).some((l) => l.includes('讀不出來')));
});
