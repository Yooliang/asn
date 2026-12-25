import { minutes } from './time.js';

const isOwn = (x) => x.own !== undefined;
const onGithub = (x) => !isOwn(x);

export const githubJobs = ({ running }) => running.filter(onGithub);

export function ownMachines({ running }) {
  const jobs = running.filter(isOwn);
  return [...new Set(jobs.map((j) => j.own))].sort((a, b) => (a || Infinity) - (b || Infinity)).map((n) => ({ n, name: n ? `自有 ${n}` : '還沒查到在哪一台', jobs: jobs.filter((j) => j.own === n) }));
}

export function ownNote(now) {
  if (!now.own) return '';
  const groups = ownMachines(now);
  const known = groups.filter((g) => g.n).length;
  const jobs = groups.reduce((sum, g) => sum + g.jobs.length, 0);
  if (!jobs) return '現在沒有在用';
  return known ? `${known} 台在跑，共 ${jobs} 項` : `共 ${jobs} 項在跑`;
}

export const ownWaiting = ({ queued }) => queued.filter(isOwn);

export function verdictText(now, at, byKind) {
  const { running, slots } = now;
  const queued = now.queued.filter(onGithub);
  const waiting = ownWaiting(now);
  if (!running.length && !now.queued.length) return '現在沒有檢查在跑。';
  const wait = (list) => minutes(at - list[0].since);
  const own = waiting.length ? `自己的機器有 ${waiting.length} 項在等，最久 ${wait(waiting)}。` : '';
  if (!queued.length) return own ? `GitHub 不塞。${own}` : '不塞，送進來的馬上就跑。';
  const used = githubJobs(now).length;
  const free = slots - used;
  const ready = queued.filter((q) => !q.id.startsWith('r')).length;
  if (ready <= free) return `不塞，GitHub 還有 ${free} 台空著。排隊的在等自己的前一輪跑完，最久 ${wait(queued)}。${own}`;
  const top = byKind(queued).sort((a, b) => b.items.length - a.items.length)[0]?.name ?? '其他';
  return `塞住了：GitHub ${slots} 台${free > 0 ? `用了 ${used} 台` : '全滿'}，最久的等了 ${wait(queued)}，排最多的是「${top}」。${own}`;
}
