import { createHash } from 'node:crypto';
import { MAIN, REPO } from './queries.mjs';

const FORGET_MS = 24 * 3600_000;
const active = (c) => c.state === 'run' || c.state === 'queue';
const machineOf = (runner) => createHash('sha256').update(runner.replace(/-\d+-\d+$/, '')).digest('hex').slice(0, 12);

export const OWN_BRANCHES = ['pack/', 'release/'];
export const mayUseOwn = ({ event, head_branch: branch, from }) => (event === 'pull_request' && from === REPO && OWN_BRANCHES.some((head) => branch?.startsWith(head))) || (event === 'push' && branch === MAIN);

export function placeOf({ labels, runner_name: runner }) {
  if (!labels.includes('self-hosted')) return { own: false };
  return { own: true, ...(runner ? { machine: machineOf(runner) } : {}) };
}

const settled = (check, place) => place !== undefined && (!place.own || check.state === 'queue' || place.machine !== undefined);

export function numberMachines(held, machines, now) {
  const kept = Object.fromEntries(Object.entries(held).filter(([id, m]) => machines.includes(id) || now - m.at < FORGET_MS));
  return [...new Set(machines)].reduce((all, id) => {
    const used = new Set(Object.values(all).map((m) => m.n));
    const free = Array.from({ length: used.size + 1 }, (_, i) => i + 1).find((n) => !used.has(n));
    return { ...all, [id]: { n: all[id]?.n ?? free, at: now } };
  }, kept);
}

export function createOwn({ rest, log, numbers: before = {} }) {
  let places = new Map();
  let numbers = before;

  async function ask(run) {
    try {
      const { status, data } = await rest('GET', `repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`);
      return status === 200 ? { found: data.jobs.map((j) => [j.id, placeOf(j)]) } : { why: String(status) };
    } catch (e) {
      return { why: e.message };
    }
  }

  async function look({ runs, checksBySuite, now }) {
    const groups = runs.filter(mayUseOwn).map((run) => ({ run, checks: (checksBySuite.get(run.check_suite_node_id) ?? []).filter(active) }));
    const answers = await Promise.all(groups.filter((g) => g.checks.some((c) => !settled(c, places.get(c.id)))).map((g) => ask(g.run)));
    const missed = answers.filter((a) => a.why);
    if (missed.length) log('ERROR', `自己的機器：有 ${missed.length} 組檢查讀不到在哪一台跑：${missed[0].why}`);

    const seen = new Map([...places, ...answers.flatMap((a) => a.found ?? [])]);
    const ids = groups.flatMap((g) => g.checks.map((c) => c.id));
    places = new Map(ids.filter((id) => seen.has(id)).map((id) => [id, seen.get(id)]));
    numbers = numberMachines(numbers, [...places.values()].flatMap((p) => p.machine ?? []), now);
    return new Map(ids.filter((id) => places.get(id)?.own !== false).map((id) => [id, numbers[places.get(id)?.machine]?.n ?? 0]));
  }

  return { look, numbers: () => numbers };
}
