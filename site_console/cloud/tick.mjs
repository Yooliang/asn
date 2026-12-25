import { createHash } from 'node:crypto';
import { createMilestone } from '../collector/milestone.mjs';
import { createRelease } from '../collector/release.mjs';
import { createPack } from '../collector/pack.mjs';
import { createMeter, REPO, unfoldCalls } from '../collector/queries.mjs';
import { BUSY_MS, changes, createCollector, IDLE_MS, summary, waitAfter } from '../collector/round.mjs';
import { cloudTurn } from '../collector/turn.mjs';
import { AT, BOARD } from './config.mjs';
import { appToken, createAppGithub } from './github-app.mjs';
import { probeAccess } from './probe.mjs';

const ACT_MS = 240_000;
const LOCK_MS = 360_000;
const EARLY_MS = 10_000;
const STALE_MS = 10 * 60_000;
const WAIT_PREVIOUS_MS = 20_000;

const print = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

export function createTick({ id, db, fetch, readPem, now, sleep, log }) {
  let core = null;
  let running = null;
  let until = 0;
  let packState = null;
  let toldNoApp = false;
  let probed = false;

  const alive = () => {
    if (now() > until) throw new Error('這一輪拖太久了，先不動手');
  };
  const save = async (path, value) => {
    alive();
    await db.set(path, value);
  };

  function readJson(text, what) {
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch (e) {
      log('ERROR', `${what}讀不出來，重新來過：${e.message}`);
      return null;
    }
  }


  const store = {
    load: () => packState,
    save: async (next) => {
      await save(AT.packState, JSON.stringify(next));
      packState = next;
    },
  };
  const config = {
    async read() {
      const [board, mode, releaser] = await Promise.all([db.get(AT.board), db.get(AT.pack), db.get(AT.releaser)]);
      if (mode === null || !['on', 'test'].includes(board)) return null;
      return JSON.stringify({ mode: board === 'test' && mode === 'on' ? 'plan' : mode, releaser });
    },
  };


  async function build(app, memo) {
    const meter = createMeter({ seed: unfoldCalls(memo?.calls), quota: memo?.quota, holdUntil: memo?.holdUntil, now });
    const token = appToken({ fetch, appId: app.id, readPem, meter, now });
    const github = createAppGithub({ fetch, token, meter, now, alive, log });
    const notify = async (text, { n }) => {
      if (!n) return log('INFO', `合併包：${text}`);
      const { status } = await github.rest('POST', `repos/${REPO}/issues/${n}/comments`, { body: text });
      if (status !== 201) throw new Error(`#${n} 留言沒成功（${status}）`);
      return undefined;
    };
    const packer = createPack({ github, config, store, notify, log, now, sleep, can: { workflows: false }, turn: cloudTurn({ read: db.get, write: db.set, swap: db.swap, now, log }) });

    let merged = await db.get(AT.merged);
    const readMilestone = createMilestone({
      graphql: github.graphql,
      load: () => readJson(merged, '已合併 PR 的存檔'),
      save: async (value) => {
        const text = JSON.stringify(value);
        if (text !== merged) await save(AT.merged, text);
        merged = text;
      },
      log,
    });
    return { app: app.id, meter, github, packer, collector: createCollector({ github, meter, readMilestone, readRelease: createRelease({ github, log }), packer, log, conflicts: memo?.conflicts, ownMachines: memo?.ownMachines }) };
  }


  async function probe() {
    if (probed) return;
    try {
      await probeAccess({ rest: core.github.rest, login: await db.get(AT.writer), log });
      probed = true;
    } catch (e) {
      log('ERROR', `權限查詢沒試成，下一輪再試：${e.message}`);
    }
  }

  async function round(board, app, memo) {
    if (!core || core.app !== app.id || memo?.id !== id) core = await build(app, memo);
    core.meter.begin();
    await probe();
    const data = await core.collector.collect(now());
    const fresh = memo?.sentAt && now() - memo.sentAt < STALE_MS;
    const { next, changed, body } = changes(data, fresh ? memo.sent : {}, print);
    if (board === 'on') {
      alive();
      await db.update(BOARD, body);
    }
    const done = board === 'on' ? { sent: next, sentAt: now() } : { sent: {}, sentAt: 0 };
    await core.packer.round();
    log('INFO', `${board === 'on' ? '' : '（試跑，沒有送上看板）'}${summary(data, changed, core.meter.tell())}`);
    return { ...done, fails: 0, next: now() + core.meter.pace(waitAfter(data)) };
  }

  async function remember(memo, patch) {
    const kept = core ? { conflicts: core.collector.conflicts(), ownMachines: core.collector.ownMachines(), ...core.meter.memo() } : {};
    await save(AT.memo, JSON.stringify({ ...(memo ?? {}), ...kept, ...patch, id }));
  }

  async function locked(board, app, began) {
    const [memoText, packText] = await Promise.all([db.get(AT.memo), db.get(AT.packState)]);
    const memo = readJson(memoText, '上一輪的記錄');
    packState = readJson(packText, '合併包的狀態');
    try {
      const result = await round(board, app, memo);
      await remember(memo, { ...result, next: Math.max(began + BUSY_MS, began + (result.next - now())) - EARLY_MS });
      return 'done';
    } catch (e) {
      const fails = (memo?.fails ?? 0) + 1;
      log('ERROR', `第 ${fails} 次失敗：${e.message}`);
      await remember(memo, { fails, next: began + Math.min(BUSY_MS * fails, IDLE_MS) - EARLY_MS });
      return 'failed';
    }
  }

  async function run() {
    const began = now();
    const board = await db.get(AT.board);
    if (board !== 'on' && board !== 'test') return 'off';
    const [app, memoText] = await Promise.all([db.get(AT.app), db.get(AT.memo)]);
    if (!app) {
      if (!toldNoApp) log('ERROR', 'GitHub App 還沒設定，先不動');
      toldNoApp = true;
      return 'off';
    }
    if (began < (readJson(memoText, '上一輪的記錄')?.next ?? 0)) return 'idle';

    const mine = `${id}:${began}`;
    const free = await db.swap(AT.lock, (held) => (held && held.until > began ? undefined : { id: mine, until: began + LOCK_MS }));
    if (!free) return 'busy';
    until = began + ACT_MS;
    try {
      return await locked(board, app, began);
    } catch (e) {
      log('ERROR', `這一輪沒收好尾：${e.message}`);
      return 'failed';
    } finally {
      await db.swap(AT.lock, (held) => (held?.id === mine ? null : undefined));
    }
  }

  return async function tick() {
    if (running) {
      await Promise.race([running.catch(() => {}), sleep(WAIT_PREVIOUS_MS)]);
      return 'busy';
    }
    running = run();
    try {
      return await running;
    } finally {
      running = null;
    }
  };
}
