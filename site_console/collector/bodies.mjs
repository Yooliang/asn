import { BODIES } from './queries.mjs';

const BATCH = 50;
const WRITER_BATCHES = 4;
const NOBODY_BATCHES = 1;
const HELD_MAX = 8_000_000;
const NOBODY_HELD_MAX = 2_000_000;
const IDLE_MS = 10 * 60_000;
const SETTLED_MS = 5_000;

const cut = (list) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

export function createBodies({ graphql, now, spare, log }) {
  let held = new Map();

  const current = (c) => held.get(c.id)?.stamp === c.updatedAt;
  const late = (list) => list.filter((c) => !current(c));
  const size = () => [...held.values()].reduce((sum, h) => sum + h.body.length, 0);

  async function fetchBatch(batch, at) {
    const { nodes } = await graphql(BODIES, { ids: batch.map((c) => c.id) });
    const bodies = new Map(nodes.filter((n) => typeof n?.body === 'string').map((n) => [n.id, n.body]));
    return batch.filter((c) => bodies.has(c.id)).map((c) => [c.id, { stamp: c.updatedAt, body: bodies.get(c.id), settled: at - Date.parse(c.updatedAt) >= SETTLED_MS, usedAt: at }]);
  }

  function forget(used, at) {
    const kept = [...held].filter(([id, h]) => h.settled && (used.has(id) || at - h.usedAt < IDLE_MS));
    held = new Map(kept.map(([id, h]) => [id, used.has(id) ? { ...h, usedAt: at } : h]));
  }

  return async function read(writers, nobody) {
    const at = now();
    const batches = [
      ...(size() < HELD_MAX ? cut(late(writers)).slice(0, WRITER_BATCHES) : []),
      ...(size() < NOBODY_HELD_MAX ? cut(late(nobody)).slice(0, NOBODY_BATCHES) : []),
    ].slice(0, Math.max(0, spare('graphql')));
    const answers = await Promise.allSettled(batches.map((batch) => fetchBatch(batch, at)));
    held = new Map([...held, ...answers.flatMap((a) => a.value ?? [])]);

    const wanted = [...writers, ...nobody];
    const missing = late(wanted).length;
    const why = answers.find((a) => a.reason)?.reason.message;
    if (missing) log('ERROR', `有 ${missing} 則留言的內文這一輪沒抓到，那幾張先不合${why ? `：${why}` : ''}`);
    const found = new Map(wanted.filter(current).map((c) => [c.id, held.get(c.id).body]));
    forget(found, at);
    return found;
  };
}
