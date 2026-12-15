export const OWNER = 'Yooliang';
export const REPO_NAME = 'asn';
export const REPO = `${OWNER}/${REPO_NAME}`;
export const MAIN = 'main';


const HOURLY_CAP = 560;
const KEEP_FREE = 20; 
const HOUR = 3600_000;

export function createMeter({ seed = [], now = () => Date.now(), cap = HOURLY_CAP } = {}) {
  let calls = seed;
  const lastHour = () => {
    calls = calls.filter((t) => t > now() - HOUR);
    return calls.length;
  };
  return {
    lastHour,
    count() {
      if (lastHour() >= cap) throw new Error(`過去一小時已打 ${cap} 次 GitHub，先停`);
      calls = [...calls, now()];
    },
    memo: () => calls,
    spare: () => cap - KEEP_FREE - lastHour(),
  };
}

const MINUTE = 60_000;
export const foldCalls = (calls) => calls.map((t) => Math.floor(t / MINUTE)).reduce((sum, m) => ({ ...sum, [m]: (sum[m] ?? 0) + 1 }), {});
export const unfoldCalls = (folded) => Object.entries(folded ?? {}).flatMap(([m, n]) => Array(n).fill((Number(m) + 1) * MINUTE - 1));


const CHECK = `databaseId name status conclusion startedAt completedAt checkSuite{workflowRun{event workflow{name}}}`;
const ROLLUP = `statusCheckRollup{contexts(first:100){totalCount nodes{... on CheckRun{${CHECK}}}}}`;
const RUNS = (n) => `checkSuites(first:${n}){totalCount nodes{databaseId status conclusion branch{name} workflowRun{event workflow{name}}}}`;
const IN_REPO = `repository(owner:"${OWNER}",name:"${REPO_NAME}")`;

const WHO = '{__typename login}';
const SAID = `id createdAt updatedAt author${WHO}`;
export const LABEL = '可合併';

export const OVERVIEW = `query{${IN_REPO}{
  pullRequests(states:OPEN,first:60,orderBy:{field:CREATED_AT,direction:DESC}){nodes{
    number title isDraft headRefOid headRefName mergeable
    comments(last:60){nodes{${SAID}}} commits(last:1){nodes{commit{${ROLLUP}}}}}}
  labeled:pullRequests(states:OPEN,first:100,labels:["${LABEL}"],orderBy:{field:CREATED_AT,direction:ASC}){nodes{number}}
  packs:refs(refPrefix:"refs/heads/pack/",first:20,orderBy:{field:ALPHABETICAL,direction:DESC}){nodes{associatedPullRequests(states:OPEN,first:2){nodes{number}}}}
  ref(qualifiedName:"refs/heads/${MAIN}"){target{... on Commit{history(first:8){nodes{
    messageHeadline committedDate associatedPullRequests(first:1){nodes{number title}} ${ROLLUP}}}}}}
}}`;

const FOR_PACK = `fragment ForPack on PullRequest{number title body state isDraft headRefOid headRefName baseRefName isCrossRepository mergeable
  labels(first:30){nodes{name}} closingIssuesReferences(first:20){nodes{number repository{nameWithOwner}}}
  timelineItems(last:50,itemTypes:[LABELED_EVENT]){nodes{... on LabeledEvent{createdAt actor${WHO} label{name}}}}
  files(first:100){totalCount nodes{path changeType}}
  comments(last:60){totalCount nodes{${SAID}}} commits(last:1){nodes{commit{${ROLLUP} ${RUNS(40)}}}}}`;
export const packQuery = (numbers) => `query{${IN_REPO}{
  ${numbers.map((n) => `p${n}:pullRequest(number:${n}){...ForPack}`).join('\n  ')}
  mainline:ref(qualifiedName:"refs/heads/${MAIN}"){target{... on Commit{history(first:40){nodes{oid messageHeadline ${RUNS(30)}}}}}}
}} ${numbers.length ? FOR_PACK : ''}`;

export const BODIES = `query($ids:[ID!]!){nodes(ids:$ids){... on IssueComment{id body}}}`;

export const SUITES =`query($ids:[ID!]!){nodes(ids:$ids){... on CheckSuite{id checkRuns(first:60,filterBy:{checkType:LATEST}){nodes{${CHECK}}}}}}`;
