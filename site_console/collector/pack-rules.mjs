import { checkState, currentChecks, dropCancelledTwins, firstLineOf, flowOf, isTrusted, isUser, reviewerOf, reviewStatus, rollupChecks, verdictOf } from './lib.mjs';
import { jobInfo, workflowInfo } from './names.mjs';
import { RIDE_LABEL, rideNote } from './pack-rule.mjs';
import { LABEL } from './queries.mjs';

const MAIN = 'main';


const DONE_OK = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const TEMPLATE = '範本';
const unique = (list) => [...new Set(list)];

function latestRuns(suites) {
  const runs = suites.filter((s) => s.workflowRun).sort((a, b) => a.databaseId - b.databaseId).map((s) => {
    const { workflow, event, createdAt } = s.workflowRun;
    return {
      id: s.databaseId,
      flow: flowOf({ workflow: workflow.name, event }),
      triggeredAt: createdAt,
      state: checkState(s),
      run: { name: workflow.name, done: s.status === 'COMPLETED', conclusion: s.conclusion ?? '' },
    };
  });
  return [...new Map(dropCancelledTwins(runs).map((r) => [r.flow, r.run])).values()];
}

export function headChecks(commit) {
  const contexts = commit?.statusCheckRollup?.contexts ?? { totalCount: 0, nodes: [] };
  const suites = commit?.checkSuites ?? { totalCount: 0, nodes: [] };
  const checks = currentChecks(rollupChecks(commit));
  const runs = latestRuns(suites.nodes);
  const named = (state) => checks.filter((c) => c.state === state);
  const listed = new Set([...named('fail'), ...named('cancel')].map((c) => c.workflow));
  const badRuns = runs.filter((r) => r.done && !DONE_OK.has(r.conclusion) && !listed.has(r.name));
  const label = (r) => workflowInfo(r.name).label;
  return {
    failed: unique([...named('fail').map((c) => jobInfo(c.workflow, c.name).label), ...badRuns.filter((r) => r.conclusion !== 'CANCELLED').map(label)]),
    cancelled: unique([...named('cancel').map((c) => jobInfo(c.workflow, c.name).label), ...badRuns.filter((r) => r.conclusion === 'CANCELLED').map(label)]),
    pending: named('run').length + named('queue').length + runs.filter((r) => !r.done).length > 0,
    passed: checks.some((c) => c.state === 'pass' && !c.workflow.includes(TEMPLATE)),
    partial: contexts.nodes.length < contexts.totalCount || suites.nodes.length < suites.totalCount || contexts.nodes.some((n) => !n.name),
    runs,
  };
}


function isHoldOn({ body }, head) {
  const line = new RegExp(`^${head.slice(0, 7)}[0-9a-f]* *(?:[：:] *)?退回|^${head.slice(0, 7)}.{0,60}(先別併|不要併)`);
  return line.test(firstLineOf(body));
}

function stance(comment, head) {
  const verdict = verdictOf(comment.body);
  const own = verdict?.sha === head ? verdict : null;
  const hold = isHoldOn(comment, head);
  return own || hold ? { hold, back: own?.pass === false, pass: own?.pass === true && !hold } : null;
}

export const counts = (comment, head) => stance(comment, head) !== null;

const OPEN_BACK = '有沒解決的退回';
const NOBODY_BACK = '有機器人或已刪除的帳號寫的退回，認不出是誰，要人看過再刪掉那則留言，或推新版';

export function mergeReview(comments, head) {
  const trusted = comments.filter(isTrusted).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const { seats, rejected } = reviewStatus(trusted, head);
  const mine = trusted.map((c) => [c, stance(c, head)]).filter(([, s]) => s).map(([c, s]) => ({ ...s, who: reviewerOf(c.body) }));
  const open = mine.some((c, i) => c.hold && !c.back && !(c.who && mine.slice(i + 1).some((later) => later.pass && later.who === c.who)));
  const nobody = comments.filter((c) => !isUser(c.author)).map((c) => stance(c, head)).some((s) => s?.hold || s?.back);
  const back = [...(rejected || open ? [OPEN_BACK] : []), ...(nobody ? [NOBODY_BACK] : [])];
  return { seats, names: unique(mine.filter((c) => c.pass).map((c) => c.who).filter(Boolean)), rejected: back.length > 0, back };
}

const LIGHT = [/^docs\//, /\.md$/i, /(^|\/)(tests?|__tests__|golden)\//, /([._-]test\.|_test\.|tests\.rs$)/];
const STRICT = [/^\.github\//, /^supabase\//, /^site_console\/(collector|cloud|test|test-helpers)\//, /(^|\/)(AGENTS|CLAUDE|SKILL)\.md$/i, /開發紀律\.md$/, /key|secret|crypt|(?<!de)sign|trust|perm|auth|pair|login|token|publish|release|deploy|security/i];
export function isLight({ files }) {
  const all = files.nodes.length > 0 && files.nodes.length >= files.totalCount;
  return all && files.nodes.every((f) => !['RENAMED', 'COPIED'].includes(f.changeType) && LIGHT.some((re) => re.test(f.path)) && !STRICT.some((re) => re.test(f.path)));
}

export function reviewProblems(node) {
  if (node.unsure) return ['還在確認留言的人是不是自己人，或留言還沒看完'];
  if (node.comments.totalCount > node.comments.nodes.length) return ['留言太多，沒辦法確認有沒有退回'];
  const { seats, names, back } = mergeReview(node.comments.nodes, node.headRefOid);
  if (isLight(node)) return seats >= 1 ? back : [...back, '還沒有人簽核'];
  if (names.length >= 2) return back;
  return [...back, seats >= 2 ? '簽核認不出是兩位不同的審查者' : `簽核只有 ${seats} 位，要兩位`];
}


export const hasLabel = (node, label = LABEL) => node.labels.nodes.some((l) => l.name === label);

export const labelEvents = (node, label = LABEL) => (node.timelineItems?.nodes ?? []).filter((e) => e.label?.name === label);
export function labelProblem(node, label = LABEL) {
  if (!hasLabel(node, label)) return '';
  const event = labelEvents(node, label).at(-1);
  if (!event) return `看不到是誰貼的「${label}」`;
  return isTrusted(event) ? '' : `貼「${label}」的人沒有寫入權`;
}
export const tipOf = (node) => node.commits.nodes[0]?.commit;

const FLOW = /^\.github\/workflows\//;
const mayTouchFlows = ({ files }) => files.nodes.length < files.totalCount || files.nodes.some((f) => FLOW.test(f.path));
export const BY_HAND = '這張要人工合：自動合併不能改檢查流程的檔案';

export const CAN_ALL = { workflows: true };
function stateProblems(node, can) {
  const c = headChecks(tipOf(node));
  const merge = { CONFLICTING: '跟主線衝突', MERGEABLE: '' }[node.mergeable] ?? 'GitHub 還在算能不能合';
  return [
    node.isDraft && '還是草稿',
    node.baseRefName !== MAIN && `不是要合進主線（${node.baseRefName}）`,
    merge,
    c.failed.length > 0 && `檢查沒過：${c.failed.join('、')}`,
    c.cancelled.length > 0 && `檢查被取消：${c.cancelled.join('、')}`,
    c.pending && '檢查還沒跑完',
    !c.passed && !c.pending && '檢查沒有一項真的成功',
    c.partial && '檢查項目看不完整',
    !can.workflows && mayTouchFlows(node) && BY_HAND,
  ].filter(Boolean);
}
export function whyNot(node, can = CAN_ALL) {
  return [...stateProblems(node, can), !node.unsure && labelProblem(node), ...reviewProblems(node)].filter(Boolean);
}

const SYNC_HEAD = /^release\/sync-\d+\.\d+\.\d+$/;
export const STOP_LABEL = '停發版';
export const SYNC_FILES = ['app/package.json', 'app/src-tauri/tauri.conf.json', 'app/src-tauri/Cargo.toml', 'plugins/claude-mod/.claude-plugin/plugin.json', 'app/src-tauri/Cargo.lock', 'app/CHANGELOG.md'];
export const isSync = (node) => SYNC_HEAD.test(node.headRefName) && !node.isCrossRepository;
export const isRiding = (node) => isSync(node) && hasLabel(node, RIDE_LABEL);

export function rideProblems(node, releaser) {
  if (!releaser) return ['沒有設發版帳號，不帶版號那張'];
  const byReleaser = (who) => isUser(who) && who.login === releaser;
  const stray = node.files.nodes.map((f) => f.path).filter((p) => !SYNC_FILES.includes(p));
  return [
    !hasLabel(node, RIDE_LABEL) && `「${RIDE_LABEL}」拿掉了`,
    hasLabel(node, STOP_LABEL) && `掛了「${STOP_LABEL}」`,
    stray.length > 0 && `改到版本檔與更新說明以外的檔（${stray.slice(0, 3).join('、')}）`,
    node.files.nodes.length < node.files.totalCount && '改到的檔看不完整',
    !byReleaser(node.author) && '不是發版帳號開的',
    hasLabel(node, RIDE_LABEL) && !byReleaser(labelEvents(node, RIDE_LABEL).at(-1)?.actor) && `「${RIDE_LABEL}」不是發版帳號貼的`,
    !node.unsure && labelProblem(node, RIDE_LABEL),
    !node.unsure && !node.comments.nodes.some((c) => byReleaser(c.author) && firstLineOf(c.body) === rideNote(node.headRefOid)) && '發版帳號還沒寫下查過這個版本',
  ].filter(Boolean);
}
export const whyNoRide = (node, can = CAN_ALL) => [...stateProblems(node, can), ...(node.unsure ? ['還在確認留言和貼標籤的人是不是自己人'] : []), ...rideProblems(node, can.releaser)];


export const EVERY_TIME = ['ASN Node 測試', 'ASN 後端測試'];
const MAY_SKIP = 'ASN Linux 建置';
const REQUIRED = [...EVERY_TIME, MAY_SKIP];
const RED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE']);
const isMerge = (c) => /^Merge pull request #/.test(c.messageHeadline);

export function mainState(commits) {
  const runsOf = commits.map((c) => latestRuns((c.checkSuites?.nodes ?? []).filter((s) => s.workflowRun?.event === 'push' && s.branch?.name === MAIN)));
  const latest = (i, name) => runsOf.slice(i, name === MAY_SKIP ? undefined : i + 1).map((runs) => runs.find((r) => r.name === name)).find(Boolean);
  const at = (i) => REQUIRED.map((name) => latest(i, name));
  const good = (r) => r?.done && r.conclusion === 'SUCCESS';
  const sha = commits[0]?.oid ?? '';
  const tip = at(0);
  const failed = REQUIRED.filter((_, i) => tip[i]?.done && RED.has(tip[i].conclusion));
  if (failed.length) return { sha, state: 'red', failed };
  const green = commits.findIndex((_, i) => at(i).every(good));
  const settled = tip.every((r) => !r || good(r));
  const waiting = green < 0 || !settled || commits.slice(0, green).some(isMerge);
  return { sha, state: waiting ? 'wait' : 'green', failed: [] };
}
