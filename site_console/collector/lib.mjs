import { jobInfo, short, splitShard, workflowInfo } from './names.mjs';
import { MAIN } from './queries.mjs';

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED']);
const SKIPPED = new Set(['SKIPPED', 'NEUTRAL']);
const ms = (iso) => (iso ? Date.parse(iso) : 0);
const HOUR = 3600_000;


export function checkState({ status, conclusion }) {
  const s = (status || '').toUpperCase();
  if (s === 'IN_PROGRESS') return 'run';
  if (s !== 'COMPLETED') return 'queue';
  const c = (conclusion || '').toUpperCase();
  if (c === 'SUCCESS') return 'pass';
  if (FAILED.has(c)) return 'fail';
  return SKIPPED.has(c) ? 'skip' : 'cancel';
}

export function toCheck(node) {
  const run = node.checkSuite?.workflowRun;
  return {
    id: node.databaseId ?? 0,
    workflow: run?.workflow?.name ?? '',
    event: run?.event ?? '',
    round: node.checkSuite?.databaseId ?? 0,
    triggeredAt: run?.createdAt ?? null,
    name: node.name ?? node.context ?? '',
    state: checkState(node),
    startedAt: node.startedAt ?? null,
    completedAt: node.completedAt ?? null,
  };
}

const later = (c, old) => ms(c.startedAt) > ms(old.startedAt) || (ms(c.startedAt) === ms(old.startedAt) && c.id > old.id);
const laterRound = (c, old) => (c.round && old.round && c.round !== old.round ? c.round > old.round : later(c, old));

function newestBy(checks, keyOf, newer) {
  const best = new Map();
  for (const c of checks) {
    const old = best.get(keyOf(c));
    if (!old || newer(c, old)) best.set(keyOf(c), c);
  }
  return [...best.values()];
}

export function latestChecks(checks) {
  const perEvent = newestBy(checks, (c) => `${c.workflow}|${c.event}|${c.name}`, laterRound);
  return newestBy(perEvent, (c) => `${c.workflow}|${c.name}`, later);
}

const AGGREGATE = /（彙總）|（合併比對）/;
const SHOTS_SCOPE = '判斷是否動到畫面';
const WHOLE_WORKFLOW_GATES = new Set(['linux-build-gate', 'node-test', 'site-gate', 'webapp-gate', 'console-gate', 'liff-gate', 'wezterm-gate']);
const GATE_PARTS = new Map([
  ['smoke-ui-gate', /^smoke-ui$/],
  ['edge-functions', /^(scope|edge-functions-run)$/],
  ['預覽站瀏覽器檢查', new RegExp(`^(預覽站瀏覽器檢查（.*|網頁版建置與瀏覽器檢查|${SHOTS_SCOPE})$`)],
]);

function partMatcher(gate) {
  if (WHOLE_WORKFLOW_GATES.has(gate)) return () => true;
  const listed = GATE_PARTS.get(gate);
  if (listed) return (base) => listed.test(base);
  const own = AGGREGATE.test(gate) && gate.replace(AGGREGATE, '').trim();
  return own ? (base) => base === own || base === SHOTS_SCOPE : null;
}

export function settleAggregates(checks) {
  return checks.map((c) => {
    const isPart = partMatcher(c.name);
    if (!isPart || c.state !== 'fail') return c;
    const parts = checks.filter((x) => x !== c && x.workflow === c.workflow && isPart(splitShard(x.name).base));
    if (parts.some((x) => x.state === 'fail')) return { ...c, state: 'skip' };
    if (parts.some((x) => x.state === 'cancel')) return { ...c, state: 'cancel' };
    return c;
  });
}

export const flowOf = ({ workflow, event }) => `${workflow}|${event}`;
const RAN = new Set(['pass', 'fail', 'run', 'queue']);

export function dropCancelledTwins(rounds) {
  const twin = (r) => rounds.some((o) => RAN.has(o.state) && o.flow === r.flow && o.triggeredAt === r.triggeredAt);
  return rounds.filter((r) => r.state !== 'cancel' || !r.triggeredAt || !twin(r));
}

const wholeState = (checks) => ['fail', 'cancel', 'run', 'queue', 'pass'].find((state) => checks.some((c) => c.state === state)) ?? 'skip';

export function currentChecks(rawChecks) {
  const rounds = new Map();
  for (const c of rawChecks) {
    const key = `${flowOf(c)}|${c.round}`;
    rounds.set(key, [...(rounds.get(key) ?? []), c]);
  }
  const kept = dropCancelledTwins([...rounds.values()].map((round) => {
    const checks = settleAggregates(latestChecks(round));
    return { id: round[0].round, flow: flowOf(round[0]), triggeredAt: round[0].triggeredAt, state: wholeState(checks), checks };
  }));
  const last = new Map();
  for (const r of kept) last.set(r.flow, Math.max(last.get(r.flow) ?? 0, r.id));
  const settled = kept.flatMap((r) => r.checks.filter((c) => c.state !== 'cancel' || !r.id || r.id === last.get(r.flow)));
  return settleAggregates(latestChecks(settled));
}

export function tally(rawChecks) {
  const checks = currentChecks(rawChecks);
  const count = (s) => checks.filter((c) => c.state === s).length;
  return {
    pass: count('pass'),
    run: count('run'),
    queue: count('queue'),
    fail: count('fail'),
    cancel: count('cancel'),
    failed: checks.filter((c) => c.state === 'fail').map((c) => jobInfo(c.workflow, c.name).label),
  };
}

export function typicalSeconds(checks) {
  const groups = new Map();
  for (const c of checks) {
    if (c.state !== 'pass' || !c.completedAt) continue;
    const secs = (ms(c.completedAt) - ms(c.startedAt)) / 1000;
    if (!(secs > 0)) continue;
    const key = `${c.workflow}|${splitShard(c.name).base}`;
    groups.set(key, [...(groups.get(key) ?? []), secs]);
  }
  return new Map([...groups].map(([k, v]) => [k, Math.round([...v].sort((a, b) => a - b)[v.length >> 1])]));
}


const VERDICT = /^([0-9a-f]{40})\s*[：:]\s*(通過|退回)/;
const SIGNED = [
  /^[ \t 　>*_#-]*審查[者人]?[ \t 　]*[：:][ \t 　]*([^\s，,。（(、]+)/m,
  /^[ \t 　>*_#-]*審查[者人]?[ \t 　]*（[ \t 　]*([^\s，,；;）、]+)/m,
  /^[ \t 　>*_#-]*第[一二]席[ \t 　]*（[ \t 　]*([^\s，,；;）、]+)/m,
  /^[ \t 　>*_#-]*(?:(?:Yooliang\/asn)?#?\d+[ \t 　]*)?(?:[一二]審[^\s（]{0,4}|簽核)（[ \t 　]*([^\s，,；;）、]+)[ \t 　]*[，,）]/m,
];
const IN_VERDICT = [/（\s*([^\s，,；;（）]+)[，,][^（）]{0,20}[一二]審/, /[一二]審[^\s（]{0,4}（\s*([^\s，,；;）、]{1,60})\s*[，,）]/];

export function firstLineOf(body) {
  const text = (body ?? '').trimStart();
  const end = text.indexOf('\n');
  return (end < 0 ? text : text.slice(0, end)).trimEnd();
}

export function verdictOf(body) {
  const m = firstLineOf(body).match(VERDICT);
  return m && { sha: m[1], pass: m[2] === '通過' };
}

export function reviewerOf(body) {
  const text = (body ?? '').trim();
  const firstLine = firstLineOf(text);
  return [...SIGNED.map((re) => text.match(re)), ...IN_VERDICT.map((re) => firstLine.match(re))].find(Boolean)?.[1] ?? '';
}

export function parseReview({ body, createdAt }) {
  const verdict = verdictOf(body);
  if (!verdict) return null;
  const who = reviewerOf(body);
  return { ...verdict, who, at: ms(createdAt), key: who || body.replace(/\s+/g, '') };
}

const sameReviewer = (a, b) => a.who !== '' && a.who === b.who;

export const isTrusted = (comment) => comment.canWrite === true;
export const isUser = (who) => who?.__typename === 'User';

export function reviewStatus(comments, head) {
  const all = comments
    .filter(isTrusted)
    .map(parseReview)
    .filter((r) => r && r.sha === head)
    .sort((a, b) => a.at - b.at);
  const byKey = new Map(all.map((r) => [r.key, r]));
  const last = [...byKey.values()];
  const rejects = last.filter((r) => !r.pass && !last.some((p) => p.pass && p.at > r.at && sameReviewer(p, r)));
  return { seats: Math.min(2, last.filter((r) => r.pass).length), rejected: rejects.length > 0 };
}


export const underOf = ({ baseRefName, baseRef }) => (baseRefName === MAIN ? null : baseRef?.associatedPullRequests?.nodes[0]?.number ?? null);

export function prStage({ t, seats, rejected, conflict, draft, under }) {
  if (t.fail > 0) return 'failed';
  if (rejected) return 'rejected';
  if (conflict) return 'conflict';
  if (t.run > 0) return 'running';
  if (t.queue > 0) return 'queued';
  if (t.cancel > 0) return 'cancelled';
  if (t.pass === 0) return 'empty';
  if (seats < 2) return 'review';
  if (draft) return 'draftReady';
  return under ? 'stacked' : 'ready';
}

export function shortTitle(title) {
  return short(title)
    .replace(/^\s*(?:feat|fix|docs|chore|test|refactor|ci|perf)\s*(?:[（(][^）)]*[）)])?\s*[：:]\s*/i, '')
    .replace(/\s*[（(]\s*#\d+[^）)]*[）)]\s*$/, '')
    .trim();
}

const rollupChecks = (commit) =>
  (commit?.statusCheckRollup?.contexts?.nodes ?? []).filter((n) => n.name || n.context).map(toCheck);

const versionOf = (node) => node.milestone?.title ?? '';

export function olderByVersion(oldest, prs) {
  const listed = new Set(prs.map((p) => p.n));
  const left = oldest.filter((node) => !listed.has(node.number)).map(versionOf);
  return [...new Set(left)].map((version) => ({ version, n: left.filter((v) => v === version).length }));
}

export function buildPr(node, wasConflict = false, review = reviewStatus) {
  const t = tally(rollupChecks(node.commits.nodes[0]?.commit));
  const { seats, rejected } = review(node.comments.nodes, node.headRefOid);
  const conflict = node.mergeable === 'CONFLICTING' || (node.mergeable === 'UNKNOWN' && wasConflict);
  const under = underOf(node);
  const { failed, ...counts } = t;
  return {
    n: node.number,
    title: shortTitle(node.title),
    draft: node.isDraft,
    version: versionOf(node),
    ...counts,
    failed,
    seats,
    rejected,
    conflict,
    ...(under ? { under } : {}),
    stage: prStage({ t, seats, rejected, conflict, draft: node.isDraft, under }),
  };
}


export function roundState(t) {
  if (t.fail > 0) return 'fail';
  if (t.run > 0) return 'run';
  if (t.queue > 0) return 'queue';
  if (t.cancel > 0) return 'cancel';
  return t.pass > 0 ? 'pass' : 'none';
}

export function buildMain(commits) {
  const rounds = commits
    .map((c) => {
      const t = tally(rollupChecks(c).filter((x) => x.event === 'push'));
      const pr = c.associatedPullRequests?.nodes?.[0];
      return {
        state: roundState(t),
        title: shortTitle(pr?.title ?? c.messageHeadline),
        pr: pr?.number ?? null,
        at: ms(c.committedDate),
        ...t,
      };
    })
    .filter((r) => r.state !== 'none');
  return { rounds };
}


const MENTION = /([\w.-]+\/[\w.-]+)?#(\d+)/g;
const OWN_REPO = 'Yooliang/asn';
const REWORK = new Set(['failed', 'rejected']);

export function mentionedIssues(title) {
  const own = [...short(title).matchAll(MENTION)].filter((m) => !m[1] || m[1] === OWN_REPO);
  return [...new Set(own.map((m) => Number(m[2])))];
}

export function issueState({ open, labels, merged }) {
  if (open.length) return open.some((p) => !p.draft && !REWORK.has(p.stage)) ? 'review' : 'doing';
  if (labels.includes('狀態-暫停')) return 'paused';
  if (labels.includes('狀態-先觀察')) return 'watch';
  if (labels.includes('狀態-等驗收')) return 'verify';
  return merged ? 'merged' : 'todo';
}

const VERSION = /^\d+(\.\d+)+$/;

export function olderVersions(current, milestones) {
  if (!VERSION.test(current ?? '')) return [];
  const byNumber = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  return milestones
    .map((m) => ({ version: m.title, n: m.issues.totalCount }))
    .filter(({ version, n }) => n > 0 && VERSION.test(version) && byNumber(version, current) < 0)
    .sort((a, b) => byNumber(b.version, a.version));
}

export function buildProgress({ title, issues, done, older = [], openPrs, mergedRefs }) {
  const landed = new Set(mergedRefs.flatMap(([, list]) => list));
  const items = issues.map((issue) => {
    const closers = issue.closedByPullRequestsReferences.nodes;
    const open = openPrs.filter((p) => closers.some((c) => c.number === p.n) || mentionedIssues(p.title).includes(issue.number));
    const unseen = closers.filter((c) => c.state === 'OPEN' && !open.some((p) => p.n === c.number)).map((c) => ({ n: c.number, draft: c.isDraft, stage: '' }));
    const all = [...open, ...unseen];
    const state = issueState({
      open: all,
      labels: issue.labels.nodes.map((l) => l.name),
      merged: landed.has(issue.number) || closers.some((c) => c.state === 'MERGED'),
    });
    const lead = state === 'review' ? all.find((p) => !p.draft && !REWORK.has(p.stage)) : all[0];
    const stage = lead?.draft ? 'draft' : lead?.stage;
    return { n: issue.number, title: shortTitle(issue.title), state, ...(stage ? { stage } : {}) };
  });
  return { ...(title ? { title } : {}), done, items: items.sort((a, b) => b.n - a.n), ...(older.length ? { older } : {}) };
}


const STUCK_AFTER = 24 * HOUR;

function owner(run, ctx) {
  const isMain = run.event === 'push' && run.head_branch === ctx.mainBranch;
  if (isMain) return { who: 'main', pr: null, old: false };
  const pr = ctx.prByBranch.get(run.head_branch) ?? run.pull_requests?.[0]?.number ?? null;
  if (!pr) return { who: 'other', pr: null, old: false, ref: run.event === 'push' ? run.head_branch : '' };
  const head = ctx.headByPr.get(pr);
  return { who: 'pr', pr, old: head !== undefined && head !== run.head_sha, ...(head === undefined ? { closed: true } : {}) };
}

export function buildNow({ runs, checksBySuite, spots = new Map(), typical, ctx, now }) {
  const running = [];
  const queued = [];
  let stuck = { n: 0, since: 0 };
  for (const run of runs) {
    const who = owner(run, ctx);
    const active = (checksBySuite.get(run.check_suite_node_id) ?? []).filter((c) => c.state === 'run' || c.state === 'queue');
    const created = ms(run.created_at);
    if (active.every((c) => c.state === 'queue') && now - created > STUCK_AFTER) {
      stuck = { n: stuck.n + Math.max(1, active.length), since: stuck.since ? Math.min(stuck.since, created) : created };
      continue;
    }
    if (active.length === 0 && run.status !== 'in_progress') {
      const flow = workflowInfo(run.name);
      queued.push({ id: `r${run.id}`, ...who, label: `${flow.label}（整組）`, kind: flow.kind, since: created });
    }
    for (const c of active) {
      const base = { id: `c${c.id}`, ...who, ...jobInfo(c.workflow || run.name, c.name), ...(spots.has(c.id) ? { own: spots.get(c.id) } : {}) };
      const at = ms(c.startedAt) || created;
      if (c.state === 'queue') queued.push({ ...base, since: at });
      else running.push({ ...base, start: at, typ: typical.get(`${c.workflow || run.name}|${splitShard(c.name).base}`) ?? null });
    }
  }
  return {
    running: running.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1)),
    queued: queued.sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1)),
    stuck,
  };
}


const BUCKET = 5 * 60_000;

export function buildHour({ passed, failed, checksBySuite, ctx, now }) {
  const end = (Math.floor(now / BUCKET) + 1) * BUCKET;
  const start = end - 12 * BUCKET;
  const within = (r) => ms(r.updated_at) >= start;
  const fails = failed.filter(within).flatMap((run) => {
    const checks = checksBySuite.get(run.check_suite_node_id);
    const names = checks ? tally(checks).failed : [];
    if (checks && names.length === 0) return [];
    const flow = workflowInfo(run.name).label;
    return [{ id: run.id, ...owner(run, ctx), labels: names.length ? names : [flow], at: ms(run.updated_at) }];
  });
  const ok = passed.filter(within);
  const slot = (t) => Math.floor((t - start) / BUCKET);
  const buckets = Array.from({ length: 12 }, (_, i) => ({
    p: ok.filter((r) => slot(ms(r.updated_at)) === i).length,
    f: fails.filter((r) => slot(r.at) === i).length,
  }));
  return { pass: ok.length, fail: fails.length, start, buckets, fails: [...fails].sort((a, b) => b.at - a.at) };
}

export { rollupChecks };
