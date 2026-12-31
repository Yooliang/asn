import { mentionedIssues, olderVersions } from './lib.mjs';

const EVERY_MS = 5 * 60_000;
export const MILESTONE = 100;
const MAX_PAGES = 60;

const ISSUES = `issues(states:OPEN,first:100,after:$issues){pageInfo{hasNextPage endCursor} nodes{
  number title labels(first:20){nodes{name}}
  closedByPullRequestsReferences(first:10,includeClosedPrs:true){nodes{number state isDraft}}}}`;
const MERGED = `pullRequests(states:MERGED,first:100,after:$merged,orderBy:{field:UPDATED_AT,direction:DESC}){
  pageInfo{hasNextPage endCursor} nodes{number title updatedAt}}`;
const VERSIONS = 'milestones(states:OPEN,first:100){nodes{title issues(states:OPEN){totalCount}}}';
const query = (args, body) => `query(${args}){repository(owner:"Yooliang",name:"asn"){${body}}}`;
export const FIRST = query('$issues:String,$merged:String', `milestone(number:${MILESTONE}){title closed:issues(states:CLOSED){totalCount} ${ISSUES}} ${VERSIONS} ${MERGED}`);
export const MORE_ISSUES = query('$issues:String', `milestone(number:${MILESTONE}){${ISSUES}}`);
export const MORE_MERGED = query('$merged:String', MERGED);

async function readAll(graphql, known) {
  const first = (await graphql(FIRST, { issues: null, merged: null })).repository;
  if (!first.milestone) throw new Error(`找不到里程碑 ${MILESTONE}`);

  let page = first.milestone.issues;
  let issues = page.nodes;
  while (page.pageInfo.hasNextPage) {
    page = (await graphql(MORE_ISSUES, { issues: page.pageInfo.endCursor })).repository.milestone.issues;
    issues = [...issues, ...page.nodes];
  }

  page = first.pullRequests;
  let prs = page.nodes;
  for (let i = 1; i < MAX_PAGES && page.pageInfo.hasNextPage && page.nodes.at(-1).updatedAt > known.through; i++) {
    page = (await graphql(MORE_MERGED, { merged: page.pageInfo.endCursor })).repository.pullRequests;
    prs = [...prs, ...page.nodes];
  }
  const refs = new Map([...known.prs, ...prs.map((p) => [p.number, mentionedIssues(p.title)])]);
  return {
    issues: [...new Map(issues.map((i) => [i.number, i])).values()],
    title: first.milestone.title ?? '',
    done: first.milestone.closed.totalCount,
    older: olderVersions(first.milestone.title, first.milestones.nodes),
    merged: { through: prs[0]?.updatedAt ?? known.through, prs: [...refs].filter(([, list]) => list.length > 0) },
  };
}

export function createMilestone({ graphql, load, save, log }) {
  let tried = -Infinity;
  let last = null;
  let merged = load() ?? { through: '', prs: [] };
  return async function milestone(now) {
    if (now - tried < EVERY_MS) return last;
    tried = now;
    try {
      const next = await readAll(graphql, merged);
      merged = next.merged;
      last = { title: next.title, issues: next.issues, done: next.done, older: next.older, merged: merged.prs, at: now };
      await save(merged);
    } catch (e) {
      log('ERROR', `${last?.title || `里程碑 ${MILESTONE}`} 進度讀不到，沿用上次的：${e.message}`);
    }
    return last;
  };
}
