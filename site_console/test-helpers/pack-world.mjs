import { createHash } from 'node:crypto';
import { createPack } from '../collector/pack.mjs';
import { createPeople } from '../collector/people.mjs';
import { RIDE_LABEL } from '../collector/pack-rule.mjs';
import { BODIES } from '../collector/queries.mjs';

const ROLES = { OWNER: 'admin', MEMBER: 'write', COLLABORATOR: 'write' };
export const roleOf = (login, roles = {}) => roles[login] ?? ROLES[login] ?? 'none';
const user = (login) => ({ __typename: 'User', login });

export const sha = (c) => String(c).repeat(40).slice(0, 40);
export const M0 = sha('0');
const iso = (min) => new Date(Date.UTC(2026, 11, 12, 0, min)).toISOString();
const NODE = 'ASN Node 測試';
const BACK = 'ASN 後端測試';
const LINUX = 'ASN Linux 建置';

export const say = (body, min = 0, login = 'MEMBER') => ({ body, createdAt: iso(min), author: user(login), canWrite: roleOf(login) !== 'none' });
export const pass = (head, who, min = 0, login = 'MEMBER') => say(`${head}：通過，審了 3 個檔\n\n審查者：${who}`, min, login);
const wrap = (nodes) => ({ totalCount: nodes.length, nodes });

export function commit(checks = [[NODE, 'node-test', 'SUCCESS'], [BACK, 'edge-functions', 'SUCCESS']], { event = 'pull_request', branch = null } = {}) {
  const live = { run: 'IN_PROGRESS', queue: 'QUEUED' };
  const state = (r) => ({ status: live[r] ?? 'COMPLETED', conclusion: live[r] ? null : r });
  const run = (workflow) => ({ event, workflow: { name: workflow } });
  const nodes = checks.map(([workflow, name, r, round], i) => ({ databaseId: i + 1, name, ...state(r), startedAt: iso(i), completedAt: null, checkSuite: { databaseId: round, workflowRun: run(workflow) } }));
  const suites = checks.map(([workflow, , r], i) => ({ databaseId: i + 1, ...state(r), branch: branch && { name: branch }, workflowRun: run(workflow) }));
  const shell = { databaseId: 0, status: 'QUEUED', conclusion: null, branch: null, workflowRun: null };
  return { statusCheckRollup: { contexts: wrap(nodes) }, checkSuites: wrap([shell, ...suites]) };
}

export function pr(number, { head = sha(number > 15 ? number : number % 10), files = ['app/ui/a.mjs'], label = '可合併', labelAt = null, labelBy = 'MEMBER', checks, comments, body = '', closes = [], ...over } = {}) {
  return {
    number, title: `標題 ${number}`, body, isDraft: false, headRefOid: head, headRefName: `work/${number}`, baseRefName: 'main', isCrossRepository: false, mergeable: 'MERGEABLE',
    labels: { nodes: label ? [{ name: label }] : [] },
    timelineItems: { nodes: label && labelBy ? [{ createdAt: labelAt === null ? null : iso(labelAt), label: { name: label }, actor: user(labelBy), canWrite: roleOf(labelBy) !== 'none' }] : [] },
    files: wrap(files.map((f) => (typeof f === 'string' ? { path: f, changeType: 'MODIFIED' } : f))),
    closingIssuesReferences: { nodes: closes.map((n) => (typeof n === 'number' ? { number: n, repository: { nameWithOwner: 'Yooliang/asn' } } : n)) },
    comments: wrap(comments ?? [pass(head, 'asn甲', 1), pass(head, 'asn乙', 2)]),
    commits: { nodes: [{ commit: commit(checks) }] },
    ...over,
  };
}

export const TEN = Object.freeze([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
export const full = (swap = {}) => TEN.flatMap((n) => (n in swap ? [swap[n]].filter(Boolean) : [pr(n)]));

export function mainCommit(oid, results = {}, title = 'Merge pull request #1 from x/y') {
  const all = { [NODE]: 'SUCCESS', [BACK]: 'SUCCESS', [LINUX]: 'SUCCESS', ...results };
  const checks = Object.entries(all).filter(([, r]) => r).map(([w, r]) => [w, w, r]);
  return { oid, messageHeadline: title, ...commit(checks, { event: 'push', branch: 'main' }) };
}

export function createShelf() {
  const bodies = new Map();
  const bare = (pr) => (c, i) => {
    const id = c.id ?? `${pr.number}/${i}/${createHash('sha1').update(c.body).digest('hex')}`;
    bodies.set(id, c.body);
    return { id, createdAt: c.createdAt, updatedAt: c.updatedAt ?? c.createdAt, author: c.author };
  };
  return {
    bodies,
    list: (pr) => (pr.comments ? { ...pr, comments: { ...pr.comments, nodes: pr.comments.nodes.map(bare(pr)) } } : pr),
    read: async ({ ids }) => ({ nodes: ids.map((id) => (bodies.has(id) ? { id, body: bodies.get(id) } : null)) }),
  };
}

export function vouchFor(options) {
  const shelf = createShelf();
  const vouch = createPeople({ graphql: async (_, variables) => shelf.read(variables), ...options });
  return (prs) => vouch(prs.map(shelf.list));
}

export function overview(prs, main = [mainCommit(M0)], older = []) {
  const all = [...prs, ...older];
  const packs = all.filter((p) => p.headRefName.startsWith('pack/') && !p.isCrossRepository);
  return {
    pullRequests: { nodes: prs },
    labeled: { nodes: all.filter((p) => p.labels.nodes.some((l) => l.name !== RIDE_LABEL)).map((p) => ({ number: p.number })) },
    riding: { nodes: all.filter((p) => p.labels.nodes.some((l) => l.name === RIDE_LABEL)).map((p) => ({ number: p.number })) },
    packs: { nodes: packs.map((p) => ({ associatedPullRequests: { nodes: [{ number: p.number }] } })) },
    all,
    main,
  };
}

export function world({ mode = 'on', state = null, main = M0, conflict = [], contained = [], failOn = () => false, mailFails = () => false, deny = {}, workflows = true, roles = {}, turn, beforeRead = () => {} } = {}) {
  const w = { mode, main, state, refs: new Map(), pulls: new Map(), commits: new Map(), landed: new Set(), calls: [], mails: [], notes: [], logs: [], next: 3700, seq: 0, clock: Date.UTC(2026, 11, 12, 12, 0, 0), failOn, mailFails };
  const branchOf = (p) => p.split('/heads/')[1];
  const tail = (p, i = -1) => p.split('/').at(i);
  const newSha = () => (0xabc0000 + (w.seq += 1)).toString(16).padStart(40, 'f');
  const ok = (data, status = 200) => ({ status, data });
  const refSha = (b) => (b === 'main' ? w.main : w.refs.get(b));

  const routes = [
    ['GET', /\/collaborators\/[^/]+\/permission$/, (p) => ok({ permission: roleOf(decodeURIComponent(tail(p, -2)), roles) })],
    ['GET', /\/git\/ref\/heads\//, (p) => (refSha(branchOf(p)) ? ok({ object: { sha: refSha(branchOf(p)) } }) : { status: 404 })],
    ['GET', /\/git\/matching-refs\/heads\//, (p) => ok([...w.refs.keys()].filter((b) => b.startsWith(branchOf(p))).map((b) => ({ ref: `refs/heads/${b}` })))],
    ['GET', /\/git\/commits\//, (p) => ok(w.commits.get(tail(p)) ?? { message: '別的', parents: [] })],
    ['GET', /\/compare\//, () => ok({ status: 'identical' })],
    ['POST', /\/git\/refs$/, (_, b) => {
      w.refs.set(b.ref.replace('refs/heads/', ''), b.sha);
      return ok({}, 201);
    }],
    ['DELETE', /\/git\/refs\/heads\//, (p) => (w.refs.delete(branchOf(p)) ? { status: 204 } : { status: 422 })],
    ['POST', /\/merges$/, (_, b) => {
      if (deny[b.head]) return deny[b.head];
      if (conflict.includes(b.head)) return { status: 409 };
      if (contained.includes(b.head)) return { status: 204 };
      const id = newSha();
      w.commits.set(id, { message: b.commit_message, parents: [{ sha: w.refs.get(b.base) }, { sha: b.head }] });
      w.refs.set(b.base, id);
      return ok({ sha: id }, 201);
    }],
    ['GET', /\/pulls\?/, (p) => ok([...w.pulls.values()].filter((x) => decodeURIComponent(p).includes(`:${x.head.ref}&`)))],
    ['POST', /\/pulls$/, (_, b) => {
      const p = { number: (w.next += 1), state: 'open', merged: false, title: b.title, body: b.body, head: { ref: b.head, sha: w.refs.get(b.head) } };
      w.pulls.set(p.number, p);
      return ok(p, 201);
    }],
    ['PUT', /\/pulls\/\d+\/merge$/, (p, b) => {
      if (w.denyFinal) return w.denyFinal;
      const it = w.pulls.get(Number(tail(p, -2)));
      if (it.head.sha !== b.sha) return { status: 409 };
      w.pulls.set(it.number, { ...it, state: 'closed', merged: true });
      w.main = newSha();
      for (const [, n] of it.title.matchAll(/#(\d+)/g)) w.landed.add(Number(n));
      return ok({ merged: true, sha: w.main });
    }],
    ['PATCH', /\/pulls\/\d+$/, (p, b) => {
      w.pulls.set(Number(tail(p)), { ...w.pulls.get(Number(tail(p))), ...b });
      return ok({});
    }],
    ['GET', /\/pulls\/\d+$/, (p) => ok(w.pulls.get(Number(tail(p))))],
  ];
  const rest = async (method, path, body) => {
    w.calls.push({ method, path, body });
    if (w.failOn(method, path)) throw new Error('連不上');
    const hit = routes.find(([m, re]) => m === method && re.test(path));
    if (!hit) throw new Error(`假的 GitHub 沒有 ${method} ${path}`);
    return hit[2](path, body);
  };
  w.shelf = createShelf();
  const graphql = async (q, variables) => {
    w.calls.push({ method: 'QUERY', path: q });
    if (w.failOn('QUERY', q)) throw new Error('連不上');
    if (q === BODIES) return w.shelf.read(variables);
    const ns = [...q.matchAll(/number:\s*(\d+)/g)].map((m) => Number(m[1]));
    if (q.includes('mainline')) {
      w.reads = (w.reads ?? 0) + 1;
      beforeRead(w, w.reads);
      const stateOf = (n) => (w.landed.has(n) || w.pulls.get(n)?.merged ? 'MERGED' : w.pulls.get(n)?.state === 'closed' ? 'CLOSED' : 'OPEN');
      const asked = ns.map((n) => [`p${n}`, { state: stateOf(n), ...w.shelf.list(w.seen.all.find((p) => p.number === n) ?? { number: n, state: 'CLOSED' }) }]);
      return { repository: { ...Object.fromEntries(asked), mainline: { target: { history: { nodes: w.seen.main } } } } };
    }
    return { repository:Object.fromEntries(ns.map((n) => [`p${n}`, { number: n, state: w.unmerged === n ? 'OPEN' : 'MERGED' }])) };
  };
  w.boot = () => {
    const packer = start();
    const look = (seen) => {
      w.seen = seen;
      return packer.look(seen);
    };
    return {
      look,
      round: async (seen) => {
        await look(seen);
        await packer.round();
      },
    };
  };
  const start = () =>
    createPack({
      github: { rest, graphql, vouch: createPeople({ rest, graphql, now: () => w.clock, log: (level, msg) => w.logs.push(`${level} ${msg}`) }) },
      ...(turn ? { turn } : {}),
      config: { read: () => (w.mode === null || w.mode.startsWith('{') ? w.mode : JSON.stringify({ mode: w.mode })) },
      store: {
        load: () => structuredClone(w.state),
        save: async (s) => {
          await null;
          if (w.saveFails) throw new Error('存不進去');
          w.state = structuredClone(s);
        },
      },
      can: { workflows },
      notify: async (text, { key, n }) => {
        if (w.mailFails()) throw new Error('寄不出去');
        w.mails.push(text);
        w.notes.push({ key, n });
      },
      log: (level, msg) => w.logs.push(`${level} ${msg}`),
      now: () => w.clock,
      sleep: async () => {},
    });
  w.github = { rest, graphql };
  w.writes = () => w.calls.filter((c) => !['GET', 'QUERY'].includes(c.method));
  w.packNode = (over = {}) => {
    const p = [...w.pulls.values()].at(-1);
    return pr(p.number, { label: null, comments: [], head: p.head.sha, headRefName: p.head.ref, title: p.title, body: p.body, ...over });
  };
  return w;
}
