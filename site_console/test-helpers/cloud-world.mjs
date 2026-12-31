import { generateKeyPairSync } from 'node:crypto';
import { createTick } from '../cloud/tick.mjs';
import { OVERVIEW } from '../collector/queries.mjs';
import { M0, mainCommit, overview, roleOf, world } from './pack-world.mjs';

export const T0 = Date.UTC(2026, 11, 12, 12, 0, 0);
export const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const PEM = key.privateKey.export({ type: 'pkcs1', format: 'pem' });

export function fakeDb(tree = {}) {
  const data = new Map(Object.entries(tree));
  const writes = [];
  const put = (path, value) => (value === null || value === undefined ? data.delete(path) : data.set(path, structuredClone(value)));
  const db = {
    data,
    writes,
    failOn: () => false,
    now: () => T0,
    async get(path) {
      if (db.failOn('get', path)) throw new Error('資料庫連不上');
      return structuredClone(data.get(path) ?? null);
    },
    async set(path, value) {
      if (db.failOn('set', path)) throw new Error('資料庫連不上');
      writes.push(path);
      const stamp = (v) => (v?.['.sv'] === 'timestamp' ? db.now() : v);
      put(path, value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stamp(v)])) : value);
    },
    async update(path, values) {
      writes.push(path);
      data.set(path, { ...(data.get(path) ?? {}), ...structuredClone(values) });
    },
    async swap(path, fn) {
      fn(null);
      const next = fn(structuredClone(data.get(path) ?? null));
      if (next === undefined) return false;
      put(path, next);
      return true;
    },
  };
  return db;
}

export const reply = (status, body, headers = {}) => ({ status, ok: status < 300, headers: new Headers(headers), text: async () => (body === undefined || body === null ? '' : JSON.stringify(body)) });
const milestone = { title: '0.5', closed: { totalCount: 3 }, issues: { pageInfo: { hasNextPage: false }, nodes: [] } };
const APP = { id: 77, slug: 'asn-console-yooliang' };

const HOUR = 3600_000;
export const rate = (kind, { limit = 5000, left, reset }) => ({ 'x-ratelimit-resource': kind, 'x-ratelimit-limit': String(limit), 'x-ratelimit-remaining': String(left), 'x-ratelimit-reset': String(Math.floor(reset / 1000)) });

export function cloudWorld({ board = 'on', pack = 'plan', prs = [], older = [], main = [mainCommit(M0)], runs = [], jobs = [{ id: 9, labels: ['ubuntu-24.04'], runner_name: 'GitHub Actions 1' }], app = APP, selection = 'selected', tree = {}, versions = {}, ...packOptions } = {}) {
  const gh = world(packOptions);
  const db = fakeDb({ 'collector/control/board': board, 'collector/control/pack': pack, 'collector/control/writer': 'MEMBER', ...(app ? { 'collector/app': app } : {}), ...tree });
  const c = { gh, db, prs, versions, older, main, runs, jobs, logs: [], requests: [], clock: T0, tokens: 0, roles: {}, slow: 0, secretReads: 0, down: false, quota: { graphql: { left: 5000, reset: T0 + HOUR }, core: { left: 5000, reset: T0 + HOUR } } };
  db.now = () => c.clock;

  async function graphql({ query, variables }) {
    if (query === OVERVIEW) {
      const history = c.main.map((m) => ({ committedDate: new Date(T0).toISOString(), associatedPullRequests: { nodes: [] }, ...m }));
      const { pullRequests, labeled, riding, packs } = overview(c.prs);
      const oldest = { nodes: [...c.older, ...c.prs.map((p) => ({ number: p.number, milestone: p.milestone }))] };
      return { repository: { pullRequests: { nodes: pullRequests.nodes.map(gh.shelf.list) }, oldest, labeled, riding, packs, ref: { target: { history: { nodes: history } } } } };
    }
    if (query.includes('milestone(')) return { repository: { milestone, milestones: { nodes: Object.entries(c.versions).map(([title, totalCount]) => ({ title, issues: { totalCount } })) }, pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } };
    if (query.includes('refs/tags/')) return { repository: { refs: { nodes: [{ name: 'v0.3.55', target: { oid: 'aaa' } }] }, line: { text: '{"floor":"0.4.0"}' } } };
    if (query.includes('CheckSuite{id')) {
      const live = { databaseId: 9, name: 'node-test', status: 'IN_PROGRESS', conclusion: null, startedAt: new Date(T0).toISOString(), completedAt: null, checkSuite: { workflowRun: { event: 'push', workflow: { name: 'ASN Node 測試' } } } };
      return { nodes: c.runs.map((r) => ({ id: r.check_suite_node_id, checkRuns: { nodes: [live] } })) };
    }
    gh.seen = overview(c.prs, c.main);
    return gh.github.graphql(query, variables);
  }
  async function answer(path, method, body) {
    if (path === '/graphql') return reply(200, { data: await graphql(body) });
    if (path.endsWith('/installation')) return selection ? reply(200, { id: 5, app_id: 77 }) : reply(404, { message: 'Not Found' });
    if (path.endsWith('/access_tokens')) {
      c.tokens += 1;
      return reply(201, { token: `token-${c.tokens}`, expires_at: new Date(c.clock + 3600_000).toISOString(), repository_selection: selection });
    }
    if (path.includes('/compare/')) return reply(200, { commits: [] });
    if (/\/actions\/runs\/\d+\/jobs/.test(path)) return c.jobs ? reply(200, { jobs: c.jobs }) : reply(403, { message: 'Resource not accessible by integration' });
    if (path.includes('/actions/runs')) return reply(200, { workflow_runs: c.runs.filter((r) => path.includes(`status=${r.status}`)) });
    if (path.includes('/collaborators/')) return reply(200, { permission: roleOf(decodeURIComponent(path.split('/').at(-2)), c.roles) });
    if (/\/issues\/\d+\/comments$/.test(path)) return reply(201, { id: 1 });
    const res = await gh.github.rest(method, path.slice(1), body);
    return reply(res.status, res.data ?? (res.message && { message: res.message }));
  }
  c.fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const at = new URL(url);
    const sent = body && JSON.parse(body);
    c.requests.push({ host: at.host, path: at.pathname + at.search, method, headers, body: sent, at: c.clock });
    c.clock += c.slow;
    if (c.down) throw new Error('連不上');
    const kind = at.pathname === '/graphql' ? 'graphql' : 'core';
    if (c.quota[kind].reset <= c.clock) c.quota[kind] = { left: 5000, reset: c.clock + HOUR };
    const res = await answer(at.pathname + at.search, method, sent);
    if (/\/installation$|\/access_tokens$/.test(at.pathname)) return res;
    c.quota[kind].left -= 1;
    return { ...res, headers: new Headers(rate(kind, c.quota[kind])) };
  };
  c.did = (method, re) => c.requests.filter((r) => r.method === method && re.test(r.path));
  c.changed = () => c.requests.filter((r) => r.method !== 'GET' && !/graphql$|access_tokens$/.test(r.path));
  c.boot = (id = 'one') =>
    createTick({
      id,
      db,
      fetch: c.fetch,
      readPem: async () => {
        c.secretReads += 1;
        return PEM;
      },
      now: () => c.clock,
      sleep: async (t) => {
        c.clock += t;
      },
      log: (level, msg) => c.logs.push(`${level} ${msg}`),
    });
  c.later = (min) => {
    c.clock += min * 60_000;
  };
  c.packState = () => JSON.parse(db.data.get('collector/pack') ?? 'null')?.pack ?? null;
  return c;
}
