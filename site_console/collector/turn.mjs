import { randomUUID } from 'node:crypto';
import { AT } from '../cloud/config.mjs';

const MINUTE = 60_000;
const ACT_MS = 5 * MINUTE; 
const HAND_MS = 10 * MINUTE; 
const SKEW_MS = MINUTE; 
const LOOK_MS = MINUTE; 

const DOWN = { at: 0 };
const isUp = (hand, at) => Number.isFinite(hand?.at) && Math.abs(hand.at - at) < HAND_MS;

function createHand({ read, write, swap, now, log }, place) {
  let id = null;

  async function lower() {
    if (id === null) return;
    const mine = id;
    id = null;
    await swap(place, (held) => (held?.id === mine ? DOWN : undefined));
  }

  async function raise() {
    const mine = randomUUID();
    id = mine;
    const before = now();
    await write(place, { id: mine, at: { '.sv': 'timestamp' } });
    const held = await read(place);
    const after = now();
    if (held?.id !== mine) return { why: '剛舉的手被另一份程式蓋掉，先讓它' };
    const skew = Math.max(before - held.at, held.at - after); 
    if (skew <= SKEW_MS) return { at: held.at };
    const why = `這裡的時鐘跟資料庫差了 ${Math.round(skew / 1000)} 秒`;
    log('ERROR', `合併包：${why}，先不動手`);
    return { why };
  }

  return {
    lower,
    async take(look) {
      const began = now();
      const late = () => (now() - began > LOOK_MS ? `舉手到現在已經 ${Math.round((now() - began) / 1000)} 秒，太久了，先讓` : '');
      try {
        const { at, why } = await raise();
        const blocked = why ?? ((await look(at)) || late());
        if (blocked) await lower();
        return blocked;
      } catch (e) {
        await lower().catch((again) => log('ERROR', `合併包：手沒放下，${HAND_MS / MINUTE} 分鐘後自己失效：${again.message}`));
        throw e;
      }
    },
  };
}

export function localTurn(tools) {
  const { read, now } = tools;
  const hand = createHand(tools, AT.localHand);
  let until = 0;
  const taken = async () => {
    const mode = await read(AT.pack); 
    return mode === null || mode === 'off' ? '' : '線上的合併包開著，工作機不動手';
  };
  return {
    async take() {
      until = 0;
      const before = await taken(); 
      if (before) return before;
      const began = now();
      const why = await hand.take(async (at) => (await taken()) || (isUp(await read(AT.cloudHand), at) ? '線上的合併包還在動手，等它做完' : ''));
      if (!why) until = began + ACT_MS;
      return why;
    },
    check() {
      if (now() >= until) throw new Error('這一輪動太久了，先停手');
    },
    async done() {
      until = 0;
      await hand.lower();
    },
  };
}

export function cloudTurn(tools) {
  const hand = createHand(tools, AT.cloudHand);
  return {
    take: () => hand.take(async (at) => (isUp(await tools.read(AT.localHand), at) ? '工作機還在動手，等它做完' : '')),
    check() {},
    done: hand.lower,
  };
}

export const FREE_TURN = { take: async () => '', check() {}, async done() {} };
