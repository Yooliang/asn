import test from 'node:test';
import assert from 'node:assert/strict';
import { AT } from '../cloud/config.mjs';
import { cloudTurn, localTurn } from '../collector/turn.mjs';

const MINUTE = 60_000;
const LIVE = { '.sv': 'timestamp' };

function shared(tree = {}, offset = {}) {
  const s = { tree, clock: 1_000_000_000, log: [], errors: [], down: false, afterWrite: () => {} };
  s.read = async (path) => {
    if (s.down) throw new Error('連不上');
    s.log.push(`讀 ${path}`);
    return s.tree[path] ?? null;
  };
  s.write = async (path, value) => {
    if (s.down) throw new Error('連不上');
    s.log.push(`寫 ${path}`);
    const stamped = Object.entries(value ?? {}).map(([k, v]) => [k, JSON.stringify(v) === JSON.stringify(LIVE) ? s.clock : v]);
    s.tree[path] = value && Object.fromEntries(stamped);
    s.afterWrite(s);
  };
  s.swap = async (path, fn) => {
    const next = fn(await s.read(path));
    if (next !== undefined) await s.write(path, next);
  };
  s.make = (kind, who, over = {}) => kind({ read: s.read, write: s.write, swap: s.swap, now: () => s.clock + (offset[who] ?? 0), log: (level, msg) => s.errors.push(`${level} ${msg}`), ...over });
  s.local = s.make(localTurn, 'local');
  s.cloud = s.make(cloudTurn, 'cloud');
  return s;
}

test('線上開關不是 off（連試算也算）：工作機不動手，也不舉手擋住線上', async () => {
  for (const mode of ['on', 'plan', '亂寫']) {
    const s = shared({ [AT.pack]: mode });
    assert.match(await s.local.take(), /線上/);
    assert.equal(s.log.some((l) => l.startsWith('寫')), false);
    assert.throws(() => s.local.check());
  }
  for (const mode of [null, 'off']) assert.equal(await shared({ [AT.pack]: mode }).local.take(), '');
});

test('讀不到線上的開關：不動手', async () => {
  const s = shared();
  s.down = true;
  await assert.rejects(s.local.take(), /連不上/);
  assert.throws(() => s.local.check());
});

test('工作機動手中：線上不動；做完就輪得到', async () => {
  const s = shared();
  assert.equal(await s.local.take(), '');
  assert.match(await s.cloud.take(), /工作機/);
  await s.local.done();
  assert.equal(await s.cloud.take(), '');
});

test('工作機看過開關、還沒舉手時線上剛好打開：舉手之後再看一次，讓給線上', async () => {
  const s = shared();
  s.afterWrite = (it) => {
    it.afterWrite = () => {};
    it.tree[AT.pack] = 'on';
  };
  assert.match(await s.local.take(), /線上/);
  assert.equal(await s.cloud.take(), '');
});

test('線上動到一半，有人把線上開關關掉：工作機要等它做完', async () => {
  const s = shared({ [AT.pack]: 'on' });
  assert.equal(await s.cloud.take(), '');
  s.tree[AT.pack] = 'off';
  assert.match(await s.local.take(), /線上/);
  assert.throws(() => s.local.check());
  await s.cloud.done();
  assert.equal(await s.local.take(), '');
});

test('線上做到一半當掉：手過期之後工作機接得了手', async () => {
  const s = shared({ [AT.pack]: 'on' });
  await s.cloud.take();
  s.tree[AT.pack] = 'off';
  s.clock += 5 * MINUTE; 
  assert.match(await s.local.take(), /線上/);
  s.clock += 5 * MINUTE;
  assert.equal(await s.local.take(), '');
});

test('不管兩邊的讀寫怎麼交錯，都不會同時輪到', async () => {
  for (let order = 0; order < 2 ** 12; order += 1) {
    const s = shared();
    const waiting = { local: [], cloud: [] };
    const gate = (who, work) => async (...args) => {
      await new Promise((go) => waiting[who].push(go));
      return work(...args);
    };
    const gated = (who) => ({ read: gate(who, s.read), write: gate(who, s.write), swap: gate(who, s.swap) });
    const pair = { local: s.make(localTurn, 'local', gated('local')), cloud: s.make(cloudTurn, 'cloud', gated('cloud')) };
    const results = {};
    for (const who of ['local', 'cloud']) pair[who].take().then((why) => (results[who] = why));
    for (let i = 0; Object.keys(results).length < 2; i += 1) {
      const first = (order >> i % 12) & 1 ? 'local' : 'cloud';
      const go = (waiting[first].length ? waiting[first] : waiting[first === 'local' ? 'cloud' : 'local']).shift();
      go?.();
      await new Promise((r) => setImmediate(r));
    }
    assert.ok(results.local !== '' || results.cloud !== '', `排法 ${order}：兩邊都輪到了`);
  }
});

test('工作機做到一半當掉：過一陣子線上自己接手，工作機那時早就不准再動', async () => {
  const s = shared();
  await s.local.take();
  s.clock += 5 * MINUTE + 1;
  assert.throws(() => s.local.check(), /太久/);
  assert.match(await s.cloud.take(), /工作機/);
  s.clock += 5 * MINUTE;
  assert.equal(await s.cloud.take(), '');
});


test('自己的鐘跟伺服器差超過一分鐘：不動手、記錯、手放下不擋對方；差一點沒關係', async () => {
  for (const who of ['local', 'cloud']) {
    for (const off of [2 * MINUTE, -2 * MINUTE, 365 * 24 * 60 * MINUTE]) {
      const s = shared({}, { [who]: off });
      assert.match(await s[who].take(), /時鐘/, `${who} ${off}`);
      assert.ok(s.errors.some((l) => /^ERROR .*時鐘/.test(l)));
      if (who === 'local') assert.throws(() => s.local.check());
      assert.equal(await s[who === 'local' ? 'cloud' : 'local'].take(), '', '對方不會被擋住');
    }
    for (const off of [50_000, -50_000]) assert.equal(await shared({}, { [who]: off })[who].take(), '');
  }
});

test('舉手那一下連線慢：不會當成時鐘不準，但超過一分鐘就讓，慢一點沒關係', async () => {
  const s = shared();
  s.afterWrite = (it) => (it.clock += 3 * MINUTE);
  assert.match(await s.cloud.take(), /太久/);
  assert.deepEqual(s.errors, []);
  const slow = shared();
  slow.afterWrite = (it) => {
    it.afterWrite = () => {};
    it.clock += 50_000;
  };
  assert.equal(await slow.cloud.take(), '');
});

test('看對方的手時被停住很久才醒來：當作沒輪到、把手放下，不會跟後來接手的一起動', async () => {
  for (const [who, other, theirs] of [['local', 'cloud', AT.cloudHand], ['cloud', 'local', AT.localHand]]) {
    const s = shared();
    let after;
    const read = async (path) => {
      const seen = await s.read(path);
      if (path === theirs) {
        s.clock += 11 * MINUTE; 
        after = await s[other].take();
      }
      return seen;
    };
    const kind = who === 'local' ? localTurn : cloudTurn;
    const turn = s.make(kind, who, { read });
    assert.match(await turn.take(), /太久/, who);
    assert.equal(after, '', '對方真的已經接手');
    if (who === 'local') assert.throws(() => turn.check());
    assert.equal(s.tree[who === 'local' ? AT.localHand : AT.cloudHand].at, 0);
  }
});

test('手的時間是伺服器蓋的；來路不明、寫在未來的手不會永久擋住對方', async () => {
  const s = shared({}, { local: 30_000 });
  await s.local.take();
  assert.equal(s.tree[AT.localHand].at, s.clock);
  for (const hand of [{ at: s.clock + 365 * 24 * 60 * MINUTE }, { until: Number.MAX_SAFE_INTEGER }, { at: '明天' }, 'x']) {
    const bad = shared({ [AT.localHand]: hand });
    assert.equal(await bad.cloud.take(), '', JSON.stringify(hand));
  }
});


test('被停住很久的那一份醒來放手：不會把後來那一份的手放掉', async () => {
  const s = shared({ [AT.pack]: 'on' });
  const later = s.make(cloudTurn, 'cloud');
  assert.equal(await s.cloud.take(), '');
  assert.equal(await later.take(), '');
  s.tree[AT.pack] = 'off';
  await s.cloud.done();
  assert.match(await s.local.take(), /線上/);
  await later.done();
  assert.equal(await s.local.take(), '');
});

test('剛舉的手被別人蓋掉：不動手，也不放掉別人的', async () => {
  const s = shared();
  s.afterWrite = (it) => {
    it.afterWrite = () => {};
    it.tree[AT.cloudHand] = { id: '別人', at: it.clock };
  };
  assert.notEqual(await s.cloud.take(), '');
  assert.equal(s.tree[AT.cloudHand].id, '別人');
});

test('舉了手之後連不上：丟錯不動手，連得上時先把手放下', async () => {
  const s = shared();
  let reads = 0;
  const read = async (path) => {
    reads += 1;
    if (reads === 2) throw new Error('連不上');
    return s.read(path);
  };
  await assert.rejects(s.make(cloudTurn, 'cloud', { read }).take(), /連不上/);
  assert.equal(await s.local.take(), '');
});
