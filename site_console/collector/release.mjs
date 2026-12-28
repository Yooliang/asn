import { memberOf } from './pack-lib.mjs';
import { PACKS_PER_RELEASE, packCounts } from './pack-rule.mjs';
import { MAIN, OWNER, REPO, REPO_NAME } from './queries.mjs';

export const LINE_FILE = 'release/version-line.json';
export const EVERY_MS = 5 * 60_000;
export const MAX_PAGES = 8;
export const PER_PAGE = 100;
export const FILE_LIMIT = 100;
export const UNKNOWN_FILE = '（檔案太多，沒讀完）';
export const TAG = /^v(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
export const PACK_SUBJECT = /^Merge pull request #(\d+) from [^/\s]+\/pack\//;

export const TAGS = `query{repository(owner:"${OWNER}",name:"${REPO_NAME}"){
  refs(refPrefix:"refs/tags/",query:"v",first:50,orderBy:{field:TAG_COMMIT_DATE,direction:DESC}){nodes{name target{oid ... on Tag{target{oid}}}}}
  line:object(expression:"${MAIN}:${LINE_FILE}"){... on Blob{text}}}}`;

export const packsQuery = (numbers) => `query{repository(owner:"${OWNER}",name:"${REPO_NAME}"){
  ${numbers.map((n) => `p${n}:pullRequest(number:${n}){number
    files(first:${FILE_LIMIT}){totalCount nodes{path}}
    commits(last:100){nodes{commit{message parents(first:2){nodes{oid}}}}}}`).join('\n  ')}
}}`;

const parts = (name) => name.match(TAG).slice(1).map(Number);

export function compareTags(a, b) {
  const [x, y] = [parts(a), parts(b)];
  const at = x.findIndex((v, i) => v !== y[i]);
  return at < 0 ? 0 : x[at] - y[at];
}

export function newestTag(nodes) {
  const found = nodes.filter((n) => TAG.test(n.name)).sort((a, b) => compareTags(b.name, a.name))[0];
  return found ? { name: found.name, oid: found.target?.target?.oid ?? found.target?.oid } : null;
}

export const versionOf = (name) => name.slice(1);
const FLOOR = /^\d{1,4}\.\d{1,4}\.0$/;
const patchUp = (version) => version.split('.').map(Number).map((v, i) => (i === 2 ? v + 1 : v)).join('.');

export function floorOf(text) {
  const floor = JSON.parse(text ?? 'null')?.floor;
  if (typeof floor !== 'string' || !FLOOR.test(floor)) throw new Error(`版本線下限讀不懂：${JSON.stringify(floor)}`);
  return floor;
}

export function bumped(name, floor) {
  return compareTags(name, `v${floor}`) < 0 ? patchUp(floor) : patchUp(versionOf(name));
}

export function packFacts(node) {
  const files = node.files.nodes.map((f) => f.path);
  const all = node.files.totalCount > files.length ? [...files, UNKNOWN_FILE] : files;
  const members = node.commits.nodes
    .map(({ commit }) => memberOf({ message: commit.message, parents: commit.parents.nodes.map((p) => ({ sha: p.oid })) }))
    .filter((m) => m && !m.sync)
    .map(({ n, title }) => ({ n, title }));
  return { n: node.number, counts: packCounts({ files: all }), prs: members };
}

async function packNumbers(github, oid) {
  let numbers = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { status, data } = await github.rest('GET', `repos/${REPO}/compare/${oid}...${MAIN}?per_page=${PER_PAGE}&page=${page}`);
    if (status !== 200) throw new Error(`讀不到上一版之後的提交（${status}）`);
    const hits = data.commits.map((c) => PACK_SUBJECT.exec(c.commit.message.split('\n')[0])).filter(Boolean).map((m) => Number(m[1]));
    numbers = [...numbers, ...hits];
    if (data.commits.length < PER_PAGE) return numbers;
  }
  throw new Error(`上一版之後的提交超過 ${MAX_PAGES * PER_PAGE} 筆，讀不完`);
}

async function readAll(github) {
  const { refs, line } = (await github.graphql(TAGS)).repository;
  const floor = floorOf(line?.text);
  const tag = newestTag(refs.nodes);
  if (!tag?.oid) throw new Error('找不到最新的發版標籤');
  const numbers = [...new Set(await packNumbers(github, tag.oid))];
  const nodes = numbers.length ? (await github.graphql(packsQuery(numbers))).repository : {};
  const packs = numbers.map((n) => nodes[`p${n}`]).filter(Boolean).map(packFacts);
  return { tag: tag.name, version: versionOf(tag.name), next: bumped(tag.name, floor), need: PACKS_PER_RELEASE, packs };
}

export function createRelease({ github, log }) {
  let tried = -Infinity;
  let last = null;
  return async function release(now) {
    if (now - tried < EVERY_MS) return last;
    tried = now;
    try {
      last = { ...(await readAll(github)), at: now };
    } catch (e) {
      log('ERROR', `發版進度讀不到，沿用上次的：${e.message}`);
    }
    return last;
  };
}
