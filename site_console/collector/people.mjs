import { createBodies } from './bodies.mjs';
import { isUser } from './lib.mjs';
import { RIDE_LABEL } from './pack-rule.mjs';
import { counts, isSync, labelEvents } from './pack-rules.mjs';
import { LABEL } from './queries.mjs';
import { REPO } from './queries.mjs';

const ASK_PER_ROUND = 10;
const YES_MS = 10 * 60_000;
const NO_MS = 60 * 60_000;
const HOUR = 3600_000;
const ASK_PER_HOUR = 120;
const STRANGERS_PER_HOUR = 60;
const CAN_WRITE = new Set(['admin', 'maintain', 'write']);

export async function askPermission(rest, login) {
  const { status, data, message = '' } = await rest('GET', `repos/${REPO}/collaborators/${encodeURIComponent(login)}/permission`);
  return { status, ok: status === 200 && CAN_WRITE.has(data?.permission), message };
}

export function createPeople({ rest, graphql, now, spare = () => Infinity, log = () => {} }) {
  const readBodies = createBodies({ graphql, now, spare, log });
  let people = new Map();
  let asked = [];
  let quietUntil = 0;

  async function ask(login) {
    const { status, ok, message } = await askPermission(rest, login);
    if (status !== 200 && status !== 404) throw new Error(`認不出 ${login} 有沒有寫入權（${status}）：${message}`);
    return { ok, until: now() + (ok ? YES_MS : NO_MS) };
  }

  const rank = (login) => (people.has(login) ? (people.get(login).ok ? 0 : 2) : 1);
  const until = (login) => people.get(login)?.until ?? 0;
  function choose(logins, at) {
    asked = asked.filter((a) => a.at > at - HOUR);
    const waiting = [...logins].sort((a, b) => rank(a) - rank(b) || until(a) - until(b));
    const left = ASK_PER_HOUR - asked.length;
    const writers = waiting.filter((l) => rank(l) === 0).slice(0, Math.min(ASK_PER_ROUND, left));
    const room = Math.min(left - writers.length, STRANGERS_PER_HOUR - asked.filter((a) => a.stranger).length, spare('core'));
    const strangers = waiting.filter((l) => rank(l) !== 0).slice(0, Math.max(0, Math.min(ASK_PER_ROUND - writers.length, room)));
    const chosen = [...writers, ...strangers];
    if (chosen.length < Math.min(ASK_PER_ROUND, waiting.length) && at >= quietUntil) {
      log('ERROR', `問寫入權的次數到這一小時的上限了，還有 ${waiting.length - chosen.length} 個人沒問；他們留過言的 PR 先不合`);
      quietUntil = at + HOUR;
    }
    asked = [...asked, ...chosen.map((login) => ({ at, stranger: rank(login) !== 0 }))];
    return chosen;
  }

  const voices = (pr) => [...pr.comments.nodes.map((c) => c.author), labelEvents(pr, isSync(pr) ? RIDE_LABEL : LABEL).at(-1)?.actor].filter(isUser);

  return async function vouch(prs) {
    const at = now();
    const known = (login) => until(login) > at;
    const asking = choose(new Set(prs.flatMap(voices).map((u) => u.login).filter((login) => !known(login))), at);
    const answers = await Promise.all(asking.map(async (login) => [login, await ask(login)]));
    people = new Map([...people, ...answers]);

    const ok = (who) => isUser(who) && known(who.login) && people.get(who.login).ok;
    const said = prs.flatMap((pr) => pr.comments.nodes);
    const bodies = await readBodies(said.filter((c) => ok(c.author)), said.filter((c) => !isUser(c.author)));
    const unread = (c) => (ok(c.author) || !isUser(c.author)) && !bodies.has(c.id);
    const fill = (c, head) => {
      const full = { ...c, body: bodies.get(c.id) ?? '' };
      return { ...full, canWrite: ok(c.author) && counts(full, head) };
    };
    return prs.map((pr) => ({
      ...pr,
      unsure: voices(pr).some((u) => !known(u.login)) || pr.comments.nodes.some(unread),
      comments: { ...pr.comments, nodes: pr.comments.nodes.map((c) => fill(c, pr.headRefOid)) },
      ...(pr.timelineItems ? { timelineItems: { ...pr.timelineItems, nodes: pr.timelineItems.nodes.map((e) => ({ ...e, canWrite: ok(e.actor) })) } } : {}),
    }));
  };
}
