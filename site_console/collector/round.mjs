import { buildHour, buildMain, buildNow, buildPr, buildProgress, mentionedIssues, olderByVersion, rollupChecks, toCheck, typicalSeconds } from './lib.mjs';
import { createOwn } from './own.mjs';
import { mergeReview } from './pack-rules.mjs';
import { MAIN, OVERVIEW, REPO, SUITES } from './queries.mjs';

const SLOTS = 60;
const HOUR = 3600_000;

const slim = (r) => ({
  id: r.id, name: r.name, event: r.event, status: r.status, head_branch: r.head_branch, from: r.head_repository?.full_name, head_sha: r.head_sha, created_at: r.created_at, updated_at: r.updated_at,
  check_suite_node_id: r.check_suite_node_id, pull_requests: (r.pull_requests ?? []).slice(0, 1).map((p) => ({ number: p.number })),
});

export function createCollector({ github, meter, readMilestone, readRelease = async () => null, packer, log, conflicts: before = [], ownMachines = {} }) {
  let round = 0;
  let recent = { passed: [], failed: [] };
  let conflicts = before;
  let failedSuites = [];
  const own = createOwn({ rest: github.rest, log, numbers: ownMachines });

  async function listRuns(query, maxPages = 1) {
    let all = [];
    for (let page = 1; page <= maxPages; page++) {
      const { status, data } = await github.rest('GET', `repos/${REPO}/actions/runs?per_page=100&page=${page}&${query}`);
      if (status !== 200) throw new Error(`讀不到檢查的清單（${status}）`);
      all = [...all, ...data.workflow_runs.map(slim)];
      if (data.workflow_runs.length < 100) break;
    }
    return all;
  }

  async function readRecent(now) {
    const since = new Date(now - 5 * HOUR).toISOString().slice(0, 19) + 'Z';
    const [passed, failed] = await Promise.all([listRuns(`status=success&created=%3E%3D${since}`, 2), listRuns(`status=failure&created=%3E%3D${since}`)]);
    const fresh = (r) => Date.parse(r.updated_at) > now - 1.2 * HOUR;
    return { passed: passed.filter(fresh), failed: failed.filter(fresh) };
  }

  async function suiteChecks(ids) {
    let map = new Map();
    for (let i = 0; i < ids.length; i += 60) {
      const { nodes } = await github.graphql(SUITES, { ids: ids.slice(i, i + 60) });
      map = new Map([...map, ...nodes.filter(Boolean).map((s) => [s.id, s.checkRuns.nodes.map(toCheck)])]);
    }
    return map;
  }

  async function collectProgress({ prNodes, prs, commits, now }) {
    const milestone = await readMilestone(now);
    if (!milestone) return {};
    const openPrs = prNodes.map((p, i) => ({ n: p.number, title: p.title, draft: p.isDraft, stage: prs[i].stage }));
    const justMerged = commits.flatMap((c) => c.associatedPullRequests.nodes).map((p) => [p.number, mentionedIssues(p.title)]);
    const { title, issues, done, older, merged, at } = milestone;
    return { progress: buildProgress({ title, issues, done, older, openPrs, mergedRefs: [...merged, ...justMerged] }), progressAt: at };
  }

  async function collectRelease(now) {
    const found = await readRelease(now);
    if (!found) return {};
    const { at, ...release } = found;
    return { release, releaseAt: at };
  }

  async function vouched(nodes) {
    try {
      return await github.vouch(nodes);
    } catch (e) {
      log('ERROR', `看板這一輪的簽核都當零席：${e.message}`);
      return nodes.map((p) => ({ ...p, comments: { ...p.comments, nodes: p.comments.nodes.map((c) => ({ ...c, canWrite: false })) } }));
    }
  }

  async function readChecks(now) {
    const [inProgress, queued, pending, latest] = await Promise.all([
      listRuns('status=in_progress'),
      listRuns('status=queued', 2),
      listRuns('status=pending'),
      round % 2 === 0 ? readRecent(now) : recent,
    ]);
    recent = latest;
    round += 1;

    const runs = [...new Map([...inProgress, ...queued, ...pending].map((r) => [r.id, r])).values()];
    const known = new Map(failedSuites);
    const hourFails = recent.failed.filter((r) => Date.parse(r.updated_at) > now - HOUR).map((r) => r.check_suite_node_id);
    const active = runs.map((r) => r.check_suite_node_id);
    const checks = await suiteChecks([...new Set([...active, ...hourFails.filter((id) => !known.has(id))])]);
    failedSuites = hourFails.map((id) => [id, checks.get(id) ?? known.get(id) ?? []]);
    return { runs, checks, spots: await own.look({ runs, checksBySuite: checks, now }) };
  }

  async function collect(now) {
    const shortUntil = meter.shortUntil();
    const [checking, answer] = await Promise.all([shortUntil ? null : readChecks(now), github.graphql(OVERVIEW)]);
    const overview = answer.repository;
    const prNodes = await vouched(overview.pullRequests.nodes);
    const commits = overview.ref.target.history.nodes;
    const ctx = {
      mainBranch: MAIN,
      prByBranch: new Map(prNodes.map((p) => [p.headRefName, p.number])),
      headByPr: new Map(prNodes.map((p) => [p.number, p.headRefOid])),
    };
    const typical = typicalSeconds([...prNodes.map((p) => p.commits.nodes[0]?.commit), ...commits].flatMap(rollupChecks));
    const prs = prNodes.map((p) => buildPr(p, conflicts.includes(p.number), mergeReview));
    conflicts = prs.filter((p) => p.conflict).map((p) => p.n);
    const older = olderByVersion(overview.oldest?.nodes ?? [], prs);
    const must = { prs, older, main: buildMain(commits), quota: shortUntil ? { shortUntil } : null };
    if (!checking) return { ...must, pack: await packer.look(overview) };
    const [pack, progress, release] = await Promise.all([packer.look(overview), collectProgress({ prNodes, prs, commits, now }), collectRelease(now)]);
    return {
      ...must,
      now: { slots: SLOTS, own: true, ...buildNow({ runs: checking.runs, checksBySuite: checking.checks, spots: checking.spots, typical, ctx, now }) },
      pack,
      hour: buildHour({ ...recent, checksBySuite: new Map(failedSuites), ctx, now }),
      ...progress,
      ...release,
    };
  }

  return { collect, conflicts: () => conflicts, ownMachines: own.numbers };
}


export const BUSY_MS = 60_000;
export const IDLE_MS = 240_000;
export const waitAfter = ({ now }) => (now && now.running.length + now.queued.length === 0 ? IDLE_MS : BUSY_MS);

export function changes(data, sent, mark = (text) => text) {
  const next = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, mark(JSON.stringify(v))]));
  const changed = Object.keys(data).filter((k) => next[k] !== sent[k]);
  return { next, changed, body: { ...Object.fromEntries(changed.map((k) => [k, data[k]])), updatedAt: { '.sv': 'timestamp' } } };
}

export const summary = ({ now, prs }, changed, quota) =>
  `${now ? `在跑 ${now.running.length}、排隊 ${now.queued.length}` : '額度不足，只做合併要用的查詢'}、PR ${prs.length}；更新 ${changed.join('、') || '只有時間'}；${quota}`;
