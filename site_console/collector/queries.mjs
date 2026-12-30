import { RIDE_LABEL } from './pack-rule.mjs';

export const OWNER = 'Yooliang';
export const REPO_NAME = 'asn';
export const REPO = `${OWNER}/${REPO_NAME}`;
export const MAIN = 'main';


const KEEP_FREE = 20;
const FLOOR_SHARE = 0.1;
const SAME_WINDOW_MS = 60_000;
const HOUR = 3600_000;
export const SLOW_MS = 180_000;
const KINDS = { graphql: 'GraphQL', core: 'REST' };
const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });

function quotaOf(header) {
  const kind = header('x-ratelimit-resource');
  const [limit, left, reset] = ['limit', 'remaining', 'reset'].map((k) => Number.parseInt(header(`x-ratelimit-${k}`), 10));
  return Object.hasOwn(KINDS, kind) && [limit, left, reset].every(Number.isFinite) ? { kind, limit, left, reset: reset * 1000 } : null;
}

const sameWindow = (a, b) => Math.abs(a.reset - b.reset) < SAME_WINDOW_MS;
function newer(old, next) {
  if (!old) return next;
  if (sameWindow(old, next)) return { limit: next.limit, left: Math.min(old.left, next.left), reset: Math.max(old.reset, next.reset) };
  return next.reset > old.reset ? next : old;
}

export function createMeter({ seed = [], quota = {}, holdUntil = 0, now = () => Date.now() } = {}) {
  let calls = seed;
  let held = quota;
  let began = quota;
  let hold = holdUntil;
  const live = (kind) => (held[kind]?.reset > now() ? held[kind] : null);
  const room = (q) => q.left - q.limit * FLOOR_SHARE;
  const lastHour = () => {
    calls = calls.filter((t) => t > now() - HOUR);
    return calls.length;
  };

  function wanted(kind) {
    const q = live(kind);
    if (!q) return 0;
    if (room(q) <= 0) return Infinity;
    const was = began[kind];
    if (!was) return 0;
    const used = sameWindow(was, q) ? was.left - q.left : q.limit - q.left;
    return (used * (q.reset - now())) / room(q);
  }

  return {
    lastHour,
    count(kind) {
      if (hold > now()) throw new Error(`GitHub 說問得太快，${hm.format(hold)} 之後再問`);
      const q = live(kind);
      if (q && q.left <= 0) throw new Error(`GitHub 的 ${KINDS[kind]} 額度用完了，${hm.format(q.reset)} 恢復，先停`);
      calls = [...calls, now()];
    },
    note(status, header) {
      const found = quotaOf(header);
      if (found) {
        const { kind, ...next } = found;
        held = { ...held, [kind]: newer(held[kind], next) };
      }
      const wait = Number.parseInt(header('retry-after'), 10);
      if ([403, 429].includes(status) && wait > 0) hold = Math.max(hold, now() + wait * 1000);
    },
    begin() {
      began = held;
    },
    pace: (base) => Math.min(Math.max(base, ...Object.keys(KINDS).map(wanted)), Math.max(base, SLOW_MS)),
    shortUntil: () => Math.max(0, ...Object.keys(KINDS).map(live).filter((q) => q && room(q) <= 0).map((q) => q.reset)),
    spare: (kind) => (live(kind)?.left ?? Infinity) - KEEP_FREE,
    memo: () => ({ calls: foldCalls(calls), quota: held, holdUntil: hold }),
    tell: () => `近一小時 GitHub ${lastHour()} 次，額度剩 ${Object.entries(KINDS).map(([kind, name]) => `${name} ${live(kind) ? `${live(kind).left}/${live(kind).limit}` : '還沒讀到'}`).join('、')}`,
  };
}

const MINUTE = 60_000;
export const foldCalls = (calls) => calls.map((t) => Math.floor(t / MINUTE)).reduce((sum, m) => ({ ...sum, [m]: (sum[m] ?? 0) + 1 }), {});
export const unfoldCalls = (folded) => Object.entries(folded ?? {}).flatMap(([m, n]) => Array(n).fill((Number(m) + 1) * MINUTE - 1));


const CHECK = `databaseId name status conclusion startedAt completedAt checkSuite{databaseId workflowRun{event createdAt workflow{name}}}`;
const rollup = (page = '', after = '') => `statusCheckRollup{contexts(first:100${after}){totalCount nodes{... on CheckRun{${CHECK}}}${page}}}`;
const ROLLUP = rollup();
const NEXT = ' pageInfo{hasNextPage endCursor}';
const changed = (after = '') => `files(first:100${after}){totalCount nodes{path changeType}${NEXT}}`;
const RUNS = (n) => `checkSuites(first:${n}){totalCount nodes{databaseId status conclusion branch{name} workflowRun{event createdAt workflow{name}}}}`;
const IN_REPO = `repository(owner:"${OWNER}",name:"${REPO_NAME}")`;

const WHO = '{__typename login}';
const SAID = `id createdAt updatedAt author${WHO}`;
export const LABEL = '可合併';

export const OVERVIEW = `query{${IN_REPO}{
  pullRequests(states:OPEN,first:60,orderBy:{field:CREATED_AT,direction:DESC}){nodes{
    number title isDraft headRefOid headRefName mergeable baseRefName baseRef{associatedPullRequests(states:OPEN,first:1){nodes{number}}} milestone{title}
    comments(last:60){nodes{${SAID}}} commits(last:1){nodes{commit{${ROLLUP}}}}}}
  oldest:pullRequests(states:OPEN,first:100,orderBy:{field:CREATED_AT,direction:ASC}){nodes{number milestone{title}}}
  labeled:pullRequests(states:OPEN,first:100,labels:["${LABEL}"],orderBy:{field:CREATED_AT,direction:ASC}){nodes{number}}
  labeledNew:pullRequests(states:OPEN,first:100,labels:["${LABEL}"],orderBy:{field:CREATED_AT,direction:DESC}){nodes{number}}
  riding:pullRequests(states:OPEN,first:5,labels:["${RIDE_LABEL}"],orderBy:{field:CREATED_AT,direction:ASC}){nodes{number}}
  packs:refs(refPrefix:"refs/heads/pack/",first:20,orderBy:{field:ALPHABETICAL,direction:DESC}){nodes{associatedPullRequests(states:OPEN,first:2){nodes{number}}}}
  ref(qualifiedName:"refs/heads/${MAIN}"){target{... on Commit{history(first:8){nodes{
    messageHeadline committedDate associatedPullRequests(first:1){nodes{number title}} ${ROLLUP}}}}}}
}}`;

const FOR_PACK = `fragment ForPack on PullRequest{number title body state author${WHO} isDraft headRefOid headRefName baseRefName isCrossRepository mergeable
  labels(first:30){nodes{name}} closingIssuesReferences(first:20){nodes{number repository{nameWithOwner}}}
  timelineItems(last:50,itemTypes:[LABELED_EVENT]){nodes{... on LabeledEvent{createdAt actor${WHO} label{name}}}}
  ${changed()}
  comments(last:60){totalCount nodes{${SAID}} pageInfo{hasPreviousPage startCursor}} commits(last:1){nodes{commit{${rollup(NEXT)} ${RUNS(40)}}}}}`;
export const packQuery = (numbers) => `query{${IN_REPO}{
  ${numbers.map((n) => `p${n}:pullRequest(number:${n}){...ForPack}`).join('\n  ')}
  mainline:ref(qualifiedName:"refs/heads/${MAIN}"){target{... on Commit{history(first:40){nodes{oid messageHeadline ${RUNS(30)}}}}}}
}} ${numbers.length ? FOR_PACK : ''}`;

export const olderCommentsQuery = (list) => `query{${IN_REPO}{
  ${list.map(({ number, at }) => `p${number}:pullRequest(number:${number}){comments(last:60,before:${JSON.stringify(at)}){totalCount nodes{${SAID}} pageInfo{hasPreviousPage startCursor}}}`).join('\n  ')}
}}`;

export const moreChecksQuery = (list) => `query{${IN_REPO}{
  ${list.map(({ number, at }) => `p${number}:pullRequest(number:${number}){headRefOid commits(last:1){nodes{commit{${rollup(NEXT, `,after:${JSON.stringify(at)}`)}}}}}`).join('\n  ')}
}}`;

export const moreFilesQuery = (list) => `query{${IN_REPO}{
  ${list.map(({ number, at }) => `p${number}:pullRequest(number:${number}){headRefOid ${changed(`,after:${JSON.stringify(at)}`)}}`).join('\n  ')}
}}`;

export const BODIES = `query($ids:[ID!]!){nodes(ids:$ids){... on IssueComment{id body}}}`;

export const SUITES =`query($ids:[ID!]!){nodes(ids:$ids){... on CheckSuite{id checkRuns(first:60,filterBy:{checkType:LATEST}){nodes{${CHECK}}}}}}`;
