import { BY_HAND, CAN_ALL, EVERY_TIME, hasLabel, headChecks, isRiding, isSync, labelProblem, mainState, reviewProblems, rideProblems, tipOf, whyNoRide, whyNot } from './pack-rules.mjs';
import { LABEL } from './queries.mjs';

export const SIZE = 10;
export const WATCH = 25;
const LEARN = 5;
export const PREFIX = 'pack/';
export const OWN_PREFIX = 'pack/auto-';
const OWN_BRANCH = /^pack\/auto-\d{8}-\d{6}$/;
export const isOwnBranch = (branch) => OWN_BRANCH.test(branch);


const MODES = new Set(['off', 'plan', 'on']);

export function parseMode(text) {
  if (text === null) return { mode: 'off' };
  try {
    const { mode, releaser } = JSON.parse(text) ?? {};
    return MODES.has(mode) ? { mode, ...(releaser && typeof releaser === 'string' ? { releaser } : {}) } : { mode: 'off', error: `看不懂的開關：${JSON.stringify(mode)}` };
  } catch (e) {
    return { mode: 'off', error: `開關內容壞掉：${e.message}` };
  }
}

export const withDefaults = (state) => ({ pack: null, conflicts: [], outbox: [], sent: [], ready: [], ...(state ?? {}) });


const labeledAt = (node) => Math.max(...(node.timelineItems?.nodes ?? []).filter((e) => e.label?.name === LABEL).map((e) => Date.parse(e.createdAt)));
const order = (node) => (Number.isFinite(labeledAt(node)) ? labeledAt(node) : Infinity);
const byLabelTime = (a, b) => (order(a) === order(b) ? a.number - b.number : order(a) - order(b));

export const toMember = (node) => ({ n: node.number, head: node.headRefOid, title: node.title, ...(isSync(node) ? { sync: true } : {}) });
export const isFull = (pack) => pack.prs.filter((m) => !m.sync).length >= SIZE;

const rowsOf = (prs, conflicts, main, can) =>
  prs.filter((p) => hasLabel(p) && !isSync(p)).sort(byLabelTime).map((node) => {
    const mine = conflicts.filter((c) => c.n === node.number && c.head === node.headRefOid);
    const clashed = mine.some((c) => !c.denied && c.main === main.sha);
    const denied = mine.some((c) => c.denied);
    return { node, why: [...new Set([...whyNot(node, can), ...(denied ? [BY_HAND] : []), ...(clashed ? ['這個版本剛才併不進包，等它更新或主線動過再試'] : [])])] };
  });

function pick(prs, conflicts, main, can) {
  const rows = rowsOf(prs, conflicts, main, can);
  const ok = rows.filter((r) => !r.why.length);
  const full = ok.slice(SIZE).map((r) => ({ n: r.node.number, why: `這一包滿 ${SIZE} 張了，等下一包` }));
  return { picked: ok.slice(0, SIZE).map((r) => r.node), skipped: [...rows.filter((r) => r.why.length).map((r) => ({ n: r.node.number, why: r.why.join('、') })), ...full] };
}

function pickRide(prs, conflicts, main, can) {
  const rows = prs.filter(isRiding).sort((a, b) => a.number - b.number).map((node) => {
    const clashed = conflicts.some((c) => c.n === node.number && c.head === node.headRefOid && (c.denied || c.main === main.sha));
    return { node, why: [...whyNoRide(node, can), ...(clashed ? ['這個版本剛才併不進包'] : [])] };
  });
  return { ride: rows.find((r) => !r.why.length)?.node, left: rows.filter((r) => r.why.length).map((r) => ({ n: r.node.number, why: r.why.join('、') })) };
}


const isOurs = (node) => isOwnBranch(node.headRefName) && !node.isCrossRepository;

function whatChanged(member, prs, can) {
  const node = prs.find((p) => p.number === member.n);
  if (!node) return `#${member.n} 已經不是開著的`;
  if (node.headRefOid !== member.head) return `#${member.n} 換了新版`;
  if (node.isDraft) return `#${member.n} 改回草稿`;
  if (member.sync) {
    const why = rideProblems(node, can.releaser);
    return why.length ? `#${member.n} ${why.join('、')}` : '';
  }
  if (!hasLabel(node)) return `#${member.n} 的「${LABEL}」拿掉了`;
  if (node.unsure) return '';
  const why = [labelProblem(node), ...reviewProblems(node)].filter(Boolean);
  return why.length ? `#${member.n} ${why.join('、')}` : '';
}

const RED_WHY = '沒過：';

function judge(pack, node, prs, main, can) {
  const is = (act, why = '') => ({ act, pack, why });
  const c = headChecks(tipOf(node));
  const rerunGreen = pack.stopped.startsWith(RED_WHY) && !c.failed.length && !c.cancelled.length && !c.pending;
  if (pack.stopped && !rerunGreen) return is('stop', pack.stopped);
  if (node.headRefOid !== pack.head) return is('stop', '包的分支被推了別的東西');
  if (c.failed.length || (c.cancelled.length && !c.pending)) return is('stop', `${RED_WHY}${[...c.failed, ...c.cancelled.map((x) => `${x}（被取消）`)].join('、')}`);
  const changed = pack.prs.map((m) => whatChanged(m, prs, can)).filter(Boolean);
  if (changed.length) return is('void', changed.join('、'));
  if (main.sha !== pack.base || node.mergeable === 'CONFLICTING') return is('void', '主線動過，這一包合不進去了');
  const ran = EVERY_TIME.every((name) => c.runs.some((r) => r.name === name && r.conclusion === 'SUCCESS'));
  const unsure = prs.some((p) => p.unsure && pack.prs.some((m) => m.n === p.number));
  if (c.pending || c.partial || !c.passed || !ran || node.isDraft || unsure) return is('checking');
  if (main.state === 'red') return { ...is('mainRed'), failed: main.failed };
  if (main.state !== 'green') return is('waitMain', '主線還沒全綠');
  return is('merge');
}

export const numbersOf = (pack) => [...(pack?.n ? [pack.n] : []), ...(pack?.prs ?? []).map((m) => m.n)];

export const labeledOf = ({ labeled, labeledNew }) => [...new Set([...labeled.nodes, ...(labeledNew?.nodes ?? [])].map((p) => p.number))];

export function readyAfter({ prs, commits }, labeled, rawState, can = CAN_ALL) {
  if (labeled.length <= WATCH) return [];
  const { conflicts, ready } = withDefaults(rawState);
  const seen = new Set(prs.map((p) => p.number));
  const good = rowsOf(prs, conflicts, mainState(commits), can).filter((r) => !r.why.length).map((r) => r.node.number);
  return [...ready.filter((n) => labeled.includes(n) && !seen.has(n)), ...good].sort((a, b) => a - b);
}

export function toWatch({ packs, riding, ...marked }, rawState, turn = 0) {
  const opened = packs.nodes.flatMap((r) => r.associatedPullRequests.nodes).map((p) => p.number);
  const rides = (riding?.nodes ?? []).map((p) => p.number);
  const { pack, ready } = withDefaults(rawState);
  const first = [...new Set([...numbersOf(pack), ...opened, ...rides])].slice(0, WATCH - SIZE);
  const rest = labeledOf(marked).filter((n) => !first.includes(n));
  const known = pack ? [] : rest.filter((n) => ready.includes(n)).slice(0, WATCH - first.length - LEARN);
  const others = rest.filter((n) => !known.includes(n));
  const room = WATCH - first.length - known.length;
  const from = others.length > room ? (Math.imul(turn, 0x9e3779b1) >>> 8) % others.length : 0;
  return [...first, ...known, ...[...others, ...others].slice(from, from + Math.min(room, others.length))];
}

export function toView({ mainline, ...asked }) {
  return { prs: Object.values(asked).filter((p) => p?.state === 'OPEN'), commits: mainline.target.history.nodes };
}

export function decide({ prs, commits }, rawState, can = CAN_ALL) {
  const state = withDefaults(rawState);
  const main = mainState(commits);
  const own = state.pack;
  const done = (d) => ({ ...d, main });
  if (own) {
    const node = prs.find((p) => (own.n ? p.number === own.n : isOurs(p) && p.headRefName === own.branch));
    if (node) return done(judge({ ...own, n: node.number }, node, prs, main, can));
    return done({ act: own.n ? 'gone' : 'resume', pack: own });
  }
  const lost = prs.filter(isOurs).sort((a, b) => a.number - b.number)[0];
  if (lost) return done({ act: 'adopt', node: lost });
  const other = prs.find((p) => p.headRefName.startsWith(PREFIX) && !p.isCrossRepository);
  if (other) return done({ act: 'idle', why: `#${other.number}（${other.headRefName}）還開著，不開新包` });
  const { picked, skipped } = pick(prs, state.conflicts, main, can);
  if (!picked.length) return done({ act: 'idle', why: skipped.length ? '貼了標籤的都還不能進包' : `沒有貼「${LABEL}」的 PR`, skipped });
  if (main.state === 'red') return done({ act: 'mainRed', failed: main.failed, picked, skipped });
  if (picked.length < SIZE) return done({ act: 'idle', why: `湊滿 ${SIZE} 張才開包，現在能進包的只有 ${picked.length} 張：${refs(picked)}`, skipped });
  const { ride, left } = pickRide(prs, state.conflicts, main, can);
  return done({ act: 'open', picked, ...(ride ? { ride } : {}), skipped: [...skipped, ...left] });
}


export const refs = (prs) => prs.map((p) => `#${p.n ?? p.number}`).join(' ');
const packRef = (pack) => `${pack.n ? `#${pack.n}` : pack.branch}（${refs(pack.prs)}）`;

export function describe(d) {
  const skipped = (d.skipped ?? []).map((s) => `\n  跳過 #${s.n}：${s.why}`).join('');
  const line = {
    idle: () => `不開包：${d.why}`,
    open: () => `會開一包 ${d.picked.length} 張：${refs(d.picked)}${d.ride ? `，帶上版號合回 #${d.ride.number}` : ''}`,
    mainRed: () => `主線紅了（${d.failed.join('、')}），不合也不開新包`,
    resume: () => `${d.pack.branch} 還沒開成 PR，會接著開完或收掉重來`,
    gone: () => `${packRef(d.pack)} 已經不在開著的清單上，會查它是合了還是關了`,
    adopt: () => `#${d.node.number}（${d.node.headRefName}）是之前開的包，會認回來接著做`,
    stop: () => `${packRef(d.pack)} 停住：${d.why}。等人把它關掉`,
    void: () => `${packRef(d.pack)} 會作廢重開：${d.why}`,
    checking: () => `${packRef(d.pack)} 檢查中，還不會合`,
    waitMain: () => `${packRef(d.pack)} 過了，還不會合：${d.why}`,
    merge: () => `${packRef(d.pack)} 會合進主線`,
  }[d.act];
  return line() + skipped;
}

const BOARD = { checking: 'checking', void: 'checking', waitMain: 'main', mainRed: 'main', merge: 'ready', stop: 'stopped' };

export function boardOf(d) {
  const state = BOARD[d.act];
  if (!state || !d.pack?.n) return null;
  return { name: d.pack.name, n: d.pack.n, prs: d.pack.prs.map((p) => p.n), state, reason: state === 'stopped' ? d.why : '' };
}

export const mails = {
  stopped: (pack) => `自動合併包停住了：Yooliang/asn#${pack.n}（${pack.name}）\n包裡：${refs(pack.prs)}\n${pack.stopped}\n\n這一包不會合，也不會再開新包。請先把有問題的那張拿掉「${LABEL}」標籤，再把 #${pack.n} 關掉，下一輪就會重新挑；標籤沒拿掉會照原樣再開一次。\n如果只是偶發，重跑紅的那幾項就好，全綠會自己接著合。`,
  mainRed: (failed) => `主線紅了：${failed.join('、')}。\n自動合併包先停下，不合也不開新包；主線變綠就會自己繼續。`,
  merged: (pack) => `合併包已合進主線：Yooliang/asn#${pack.n}（${pack.name}）\n包裡：${refs(pack.prs)}`,
};


const WIDE = { '#': '＃', '@': '＠', '<': '＜', '>': '＞', '[': '［', ']': '］', '`': '｀', '!': '！', '&': '＆', '\\': '＼' };
const PLAIN_MAX = 300;
export const plain = (text) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/[#@<>[\]`!&\\]/g, (c) => WIDE[c])
    .replace(/:\/\//g, '：／／')
    .replace(/\b(GH)-(?=\d)/gi, '$1－')
    .replace(/\bwww\./gi, 'www．')
    .trim()
    .slice(0, PLAIN_MAX);

const stamp = (now) => new Date(now).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).replace(/[-:]/g, '').replace(' ', '-');

export const newPack = (now, base) => ({ name: `auto-${stamp(now)}`, branch: `${PREFIX}auto-${stamp(now)}`, base, phase: 'building', head: base, n: null, prs: [], stopped: '' });
export const packTitle = (pack) => `合併包 ${pack.name}： ${refs(pack.prs)}`;
export const mergeMessage = ({ n, title }) => `Merge pull request #${n}: ${plain(title)}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;

const SYNC_TITLE = /^release: \d+\.\d+\.\d+ 版號合回主線$/;
export function memberOf({ message, parents }) {
  const m = message.match(/^Merge pull request #(\d+): (.*)/);
  return m && parents.length === 2 ? { n: Number(m[1]), head: parents[1].sha, title: m[2], ...(SYNC_TITLE.test(m[2]) ? { sync: true } : {}) } : null;
}

const ONE_SIDE = /^[\s>*_-]*只改一邊[\s*_]*[：:](.*)$/;
function withoutNotes(text) {
  let kept = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf('<!--', from);
    const end = start < 0 ? -1 : text.indexOf('-->', start + 4);
    if (end < 0) return kept + text.slice(from);
    kept += text.slice(from, start);
    from = end + 3;
  }
}
function oneSide(body) {
  const lines = withoutNotes(body ?? '').split(/\r?\n/);
  return lines.map((l) => l.match(ONE_SIDE)?.[1].replace(/\*+/g, '').trim()).find((t) => t && !/^(…|\.\.\.)/.test(t)) ?? '';
}

export function packBody(prs) {
  const sides = prs.map((p) => [p.n, oneSide(p.body)]).filter(([, t]) => t).map(([n, t]) => `#${n} ${plain(t)}`);
  return [
    '## 說明',
    '合併包：下面每張都已各自簽核、自己的檢查全綠，先併到這支分支整包檢查一次，全綠後一次合進主線。這裡只有合併提交，沒有另外改程式；審查與說明看各張 PR。',
    '',
    ...prs.map((p) => `- #${p.n}（\`${p.head}\`）${plain(p.title)}${p.sync ? `（自動發版檢查過，搭這一包進主線，不算在 ${SIZE} 張裡）` : ''}`),
    '',
    ...prs.flatMap((p) => p.closes).map((n) => `Closes #${n}`),
    '',
    ...(sides.length ? [`只改一邊：${sides.join('；')}`, ''] : []),
    '## 必填檢查',
    '- [x] **手機和電腦一起改了嗎？** 說明：各張 PR 各自寫明並審過，這張只把它們併在一起',
    '- [x] **測試用的是真資料或真路徑嗎？** 說明：各張 PR 各自的測試，這裡整包再跑一次',
    '- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：見各張 PR 的說明，這張沒有新增測試',
    '- [x] **有新增的共用東西嗎？** 說明：無',
    '- [x] **這張少做了什麼？** 說明：無',
    '',
    '## 復發單號',
    '不是復發：這是合併包，各張是不是復發由各自的 PR 檢查過',
    '',
    '## 預期畫面差異',
    '各張 PR 已登記並看過的差異，沒有多的',
    '',
    '## 回退方式',
    '單獨退某一張：git revert -m 1 那一張的合併提交',
    '',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    '',
  ].join('\n');
}
