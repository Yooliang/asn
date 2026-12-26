import { alarmText } from './alarm.js';
import { subscribe } from './feed.js';
import { githubJobs, ownMachines, ownNote, ownWaiting, verdictText } from './machines.js';
import { heading, leftLabel, progressNote } from './progress-title.js';
import { clockOffset, ago, clock, day, minutes } from './time.js';

const REPO = 'https://github.com/Yooliang/asn';
const STALE_MS = 5 * 60_000;
const PROGRESS_STALE_MS = 20 * 60_000;
const RELEASE_STALE_MS = 20 * 60_000;
const KINDS = [
  ['shot', '畫', '畫面比對'],
  ['build', '編', '編譯'],
  ['test', '測', '測試'],
  ['back', '後', '後端'],
  ['rule', '規', '規則'],
  ['site', '官', '官網'],
  ['ship', '發', '發版'],
];

const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'vars') for (const [name, val] of Object.entries(v)) el.style.setProperty(name, val);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text;
};
const link = (href, props, ...kids) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...props }, ...kids);
const prUrl = (n) => `${REPO}/pull/${n}`;

const isDeploy = (x) => !x.pr && (x.kind === 'ship' || x.kind === 'site');

function whoLabel(x) {
  if (isDeploy(x)) return 'Deploy';
  if (x.who === 'main') return 'Main';
  if (x.pr) return `#${x.pr}`;
  return x.ref ? x.ref : '其他';
}
const whoUrl = (x) => (x.pr ? prUrl(x.pr) : `${REPO}/actions${x.who === 'main' ? '?query=branch%3Amain' : ''}`);


let data = null;
let link_ = 'connecting';
let drawn = {};

function normalize(raw) {
  const now = raw.now ?? {};
  return {
    updatedAt: raw.updatedAt ?? 0,
    shortUntil: raw.quota?.shortUntil ?? 0,
    now: { slots: now.slots ?? 60, own: now.own === true, running: now.running ?? [], queued: now.queued ?? [], stuck: now.stuck ?? { n: 0 } },
    prs: (raw.prs ?? []).map((p) => ({ ...p, failed: p.failed ?? [] })),
    pack: raw.pack ? { ...raw.pack, prs: raw.pack.prs ?? [], reason: raw.pack.reason ?? '' } : null,
    main: { rounds: (raw.main?.rounds ?? []).map((r) => ({ ...r, failed: r.failed ?? [] })) },
    hour: { pass: 0, fail: 0, buckets: [], ...(raw.hour ?? {}), fails: raw.hour?.fails ?? [] },
    progress: raw.progress ? { title: raw.progress.title ?? '', done: raw.progress.done ?? 0, items: raw.progress.items ?? [] } : null,
    progressAt: raw.progressAt ?? 0,
    release: raw.release ? { ...raw.release, packs: (raw.release.packs ?? []).map((p) => ({ ...p, prs: p.prs ?? [] })) } : null,
    releaseAt: raw.releaseAt ?? 0,
  };
}

const serverNow = () => Date.now() + clockOffset();
const isStale = () => data !== null && serverNow() - data.updatedAt > STALE_MS;
const viewNow = () => (isStale() ? data.updatedAt : Math.max(serverNow(), data.updatedAt));


function drawLamps(d) {
  const round = d.main.rounds[0];
  const mainWord = { fail: '沒過', run: '檢查中', queue: '排隊中', cancel: '被取消', pass: '正常' }[round?.state] ?? '—';
  const lastDone = d.main.rounds.find((r) => r.state === 'pass' || r.state === 'fail');
  const mainBad = round?.state === 'fail' || lastDone?.state === 'fail';
  const count = (f) => d.prs.filter(f).length;
  const failed = count((p) => p.fail > 0);
  const rejected = count((p) => p.rejected);
  const ready = count((p) => p.stage === 'ready');
  const lamp = (href, name, value, state) => h('a', { href, class: `lamp ${state}` }, h('span', {}, name), h('b', {}, value));
  $('lamps').replaceChildren(
    lamp('#s-main', '主線', mainBad && round.state !== 'fail' ? '上一輪沒過' : mainWord, mainBad ? 'bad' : round?.state === 'pass' ? 'good' : 'on'),
    lamp('#s-prs', '檢查沒過', `${failed} 張`, failed ? 'bad' : 'off'),
    lamp('#s-prs', '審查退回', `${rejected} 張`, rejected ? 'on' : 'off'),
    lamp('#s-prs', '可以合併', `${ready} 張`, ready ? 'good' : 'off'),
  );
}


function berth(job) {
  return link(
    whoUrl(job),
    { class: `berth${job.old ? ' old' : ''}`, 'data-start': job.start, 'data-typ': job.typ, 'data-key': job.id },
    h('span', { class: 'top' }, h('b', {}, whoLabel(job)), h('span', { class: 'time' })),
    h('span', { class: 'what' }, isDeploy(job) && job.ref ? `${job.ref} ${job.label}` : job.label),
    h('i', { class: 'strip', 'aria-hidden': 'true' }, h('i')),
  );
}

function berths(box, jobs) {
  const have = new Map([...box.querySelectorAll('a.berth')].map((el) => [el.dataset.key, el]));
  return jobs.map((j) => {
    const el = have.get(j.id);
    return el && el.classList.contains('old') === Boolean(j.old) ? el : berth(j);
  });
}

function drawMachines({ now }) {
  const box = $('berths');
  const jobs = berths(box, githubJobs(now));
  const free = Array.from({ length: Math.max(0, now.slots - jobs.length) }, () => h('div', { class: 'berth free', 'aria-hidden': 'true' }));
  box.replaceChildren(...jobs, ...free);
  const empty = now.slots - jobs.length;
  setText($('machines-note'), empty > 0 ? `${jobs.length} 台在跑，空 ${empty} 台` : `${jobs.length} 台全滿`);
}

function drawOwn({ now }) {
  const box = $('own');
  setText($('own-note'), ownNote(now));
  if (!now.own) {
    console.info('[主控台] 資料裡沒有自己的機器，收集程式可能還沒換新');
    box.replaceChildren(h('p', { class: 'clear' }, '暫時讀不到。'));
    return;
  }
  const groups = ownMachines(now);
  const waiting = ownWaiting(now);
  box.replaceChildren(
    ...(groups.length
      ? groups.map((g) => h('div', { class: 'machine' }, h('h3', {}, g.name, h('small', {}, `${g.jobs.length} 項在跑`)), h('div', { class: 'berths' }, ...berths(box, g.jobs))))
      : [h('p', { class: 'clear' }, '現在沒有檢查在自己的機器上跑。')]),
    waiting.length ? h('p', { class: 'aside' }, `還有 ${waiting.length} 項在等自己的機器，最久 `, h('span', { 'data-since': waiting[0].since })) : '');
}

function tickMachines(t) {
  for (const el of document.querySelectorAll('a.berth')) {
    const secs = Math.max(0, (t - Number(el.dataset.start)) / 1000);
    const typ = Number(el.dataset.typ) || 0;
    const slow = typ > 0 && secs > typ * 1.5 && secs > 300;
    setText(el.querySelector('.time'), secs < 60 ? '0 分' : minutes(secs * 1000));
    el.classList.toggle('slow', slow);
    el.style.setProperty('--done', typ ? Math.min(0.96, secs / typ).toFixed(3) : '0.5');
    const what = el.querySelector('.what').textContent;
    el.title = typ ? `${what}，平常約 ${minutes(typ * 1000)}${slow ? '，這次偏久' : ''}` : what;
  }
}


const byKind = (list) => KINDS.map(([id, char, name]) => ({ id, char, name, items: list.filter((q) => q.kind === id) })).filter((g) => g.items.length);

function car(group) {
  const fresh = group.items.filter((q) => !q.old).length;
  const pips = group.items.map((_, i) => h('i', { class: i < fresh ? '' : 'old' }));
  return h('span', { class: `car${fresh ? '' : ' old'}`, title: `${group.name} ${group.items.length} 項` }, h('em', {}, group.char), ...pips);
}

function drawQueue({ now }) {
  const { queued, stuck } = now;
  const open = new Set([...$('queue').querySelectorAll('details[open]')].map((d) => d.dataset.key));
  const names = [...new Set(queued.map(whoLabel))];
  const trains = names.map((name) => [name, queued.filter((q) => whoLabel(q) === name)]);

  setText($('queue-note'), queued.length ? `${queued.length} 項，${trains.length} 列` : '沒有人在排');
  $('queue-mix').replaceChildren(
    ...(queued.length
      ? [h('div', { class: 'mix' }, ...byKind(queued).sort((a, b) => b.items.length - a.items.length).map((g) =>
          h('span', { vars: { '--n': g.items.length } },h('b', {}, g.items.length), h('em', {}, g.name))))]
      : [h('p', { class: 'clear' }, '月台是空的，下一個進來馬上就能跑。')]),
  );

  $('queue').replaceChildren(...trains.map(([key, items]) =>
    h('details', { class: 'train', 'data-key': key, open: open.has(key) },
      h('summary', { 'aria-label': `${key}，${items.length} 項排隊` },
        h('b', {}, key),
        h('span', { class: 'cars' }, ...byKind(items).map(car)),
        h('span', { class: 'wait', 'data-since': items[0].since })),
      h('ul', {}, ...items.map((q) =>
        h('li', { class: q.old ? 'old' : '' }, h('span', {}, q.label), q.old ? h('small', {}, '改版前留下的') : null, h('span', { class: 'wait', 'data-since': q.since })))),
      link(whoUrl(items[0]), { class: 'open-link' }, items[0].pr ? `打開 ${key}` : '打開清單'))));

  const old = queued.filter((q) => q.old).length;
  const notes = [old ? `其中 ${old} 項是改版前留下的，作者已經換了新版。` : '', stuck.n ? `另有 ${stuck.n} 項從 ${day(stuck.since)} 卡到現在都沒動，沒有算進來。` : ''];
  setText($('queue-aside'), notes.filter(Boolean).join(''));
}

function tickWaits(t) {
  for (const el of document.querySelectorAll('[data-since]')) {
    const ms = t - Number(el.dataset.since);
    setText(el, minutes(ms));
    el.classList.toggle('long', ms > 30 * 60_000);
  }
}


const STATES = [['pass', '過'], ['run', '跑'], ['queue', '排'], ['fail', '沒過'], ['cancel', '取消']];

function checkBar(t) {
  const parts = STATES.filter(([s]) => t[s] > 0);
  if (!parts.length) return h('div', { class: 'bar-empty' }, '還沒開始檢查');
  return h('div', { class: 'checks' },
    h('div', { class: 'segs' }, ...parts.map(([s]) => h('i', { class: `seg ${s}`, vars: { '--n': t[s] } }, s === 'fail' ? '✕' : ''))),
    h('p', { class: 'counts' }, ...parts.map(([s, word]) => h('span', { class: s }, h('b', {}, t[s]), word))));
}

function seats(p) {
  const n = p.seats;
  const marks = p.rejected ? [...Array(Math.min(1, n)).fill('yes'), 'no'] : Array(n).fill('yes');
  const all = [...marks, 'wait', 'wait'].slice(0, 2);
  return h('div', { class: 'seats', role: 'img', 'aria-label': p.rejected ? '被退回' : `審查 ${n}／2` },
    ...all.map((m) => h('i', { class: `seat is-${m}` }, { yes: '✓', no: '退', wait: '審' }[m])));
}

const GATES = {
  failed: ['stop', '要修'],
  rejected: ['hold', '要改'],
  conflict: ['hold', '撞主線'],
  running: ['wait', '檢查中'],
  queued: ['wait', '排隊中'],
  cancelled: ['hold', '要重跑'],
  empty: ['wait', '未開始'],
  review: ['wait', '等審查'],
  draftReady: ['draft', '等轉正式'],
  ready: ['go', '可以合併'],
};

const extra = (p) => [p.conflict && p.stage !== 'conflict' ? '跟主線撞到' : '', p.failed.length ? `沒過：${p.failed.join('、')}` : ''].filter(Boolean).join('；');

function prRow(p) {
  const [state, word] = GATES[p.stage] ?? ['wait', ''];
  const note = extra(p);
  return link(prUrl(p.n), { class: `pr${p.draft ? ' is-draft' : ''}` },
    h('p', { class: 'name' }, h('b', {}, `#${p.n}`), p.draft ? h('small', {}, '草稿') : null, h('span', {}, p.title)),
    h('div', { class: 'route' }, checkBar(p), seats(p), h('span', { class: `gate is-${state}` }, word)),
    note ? h('p', { class: 'why' }, note) : null);
}

const ORDER = ['ready', 'failed', 'rejected', 'conflict', 'cancelled', 'review', 'running', 'queued', 'empty', 'draftReady'];

function drawPrs({ prs }) {
  const rank = (p) => ORDER.indexOf(p.stage);
  const sorted = [...prs].sort((a, b) => a.draft - b.draft || rank(a) - rank(b) || b.n - a.n);
  const drafts = sorted.filter((p) => p.draft);
  const live = sorted.filter((p) => !p.draft);
  setText($('prs-note'), `${live.length} 張正式，${drafts.length} 張草稿`);
  $('prs').replaceChildren(
    ...(live.length ? live.map(prRow) : [h('p', { class: 'clear' }, '沒有正式的 PR 在等。')]),
    ...(drafts.length ? [h('h3', {}, `草稿 ${drafts.length} 張`), ...drafts.map(prRow)] : []));
}


const PACK_GATES = { checking: ['wait', '檢查中'], main: ['wait', '等主線'], ready: ['go', '可以合併'], stopped: ['stop', '停住'] };

function drawPack({ pack }) {
  $('pack').hidden = !pack;
  if (!pack) return $('pack').replaceChildren();
  const [state, word] = PACK_GATES[pack.state] ?? ['wait', ''];
  return $('pack').replaceChildren(
    link(prUrl(pack.n), { class: 'pr' },
      h('p', { class: 'name' }, h('b', {}, `#${pack.n}`), h('small', {}, '合併包'), h('span', { class: 'in-pack' }, pack.prs.map((n) => `#${n}`).join(' ')), h('span', { class: `gate is-${state}` }, word)),
      pack.reason ? h('p', { class: 'why' }, pack.reason) : null));
}


const MARK = { pass: '✓', fail: '✕', run: '', queue: '', cancel: '–' };
const ROUND_WORD = { pass: '全部過了', fail: '沒過', run: '檢查中', queue: '排隊中', cancel: '被取消' };

function drawMain({ main }) {
  const [latest, ...before] = main.rounds;
  if (!latest) {
    setText($('main-note'), '');
    $('main').replaceChildren(h('p', { class: 'clear' }, '最近沒有新的合併。'));
    return;
  }
  setText($('main-note'), `最新一輪 ${ROUND_WORD[latest.state]}`);
  const stop = (r, i) => link(r.pr ? prUrl(r.pr) : `${REPO}/commits/main`, { class: `stop ${r.state}${i === 0 ? ' latest' : ''}`, title: `${r.title}：${ROUND_WORD[r.state]}` }, h('i', {}, MARK[r.state]), h('span', {}, r.pr ? `#${r.pr}` : clock(r.at)));
  $('main').replaceChildren(
    h('div', { class: 'line' }, ...[latest, ...before.slice(0, 5)].map(stop).reverse()),
    h('div', { class: 'latest-round' }, h('p', { class: 'name' }, latest.pr ? h('b', {}, `#${latest.pr}`) : null, h('span', {}, latest.title)), checkBar(latest)),
    latest.failed.length ? h('p', { class: 'why' }, `沒過：${latest.failed.join('、')}`) : '');
}

function drawHour({ hour }) {
  setText($('hour-note'), `過 ${hour.pass} 組，沒過 ${hour.fail} 組`);
  const top = Math.max(4, ...hour.buckets.map((b) => b.p + b.f));
  const bars = h('div', { class: 'bars', role: 'img', 'aria-label': `最近一小時過 ${hour.pass} 組，沒過 ${hour.fail} 組`, vars: { '--top': top } },
    ...hour.buckets.map((b) => h('span', {}, b.f ? h('i', { class: 'fail', vars: { '--n': b.f } }, '✕') : null, b.p ? h('i', { class: 'pass', vars: { '--n': b.p } }) : null)));
  const axis = hour.start ? h('p', { class: 'axis' }, h('span', {}, clock(hour.start)), h('span', {}, clock(hour.start + 30 * 60_000)), h('span', {}, clock(hour.start + 60 * 60_000))) : null;
  const rows = hour.fails.slice(0, 8).map((f) => h('li', {}, link(whoUrl(f), {}, h('i', { class: 'sw fail' }, '✕'), h('b', {}, whoLabel(f)), h('span', {}, f.labels.join('、')), f.old ? h('small', {}, '已換新版') : null, h('time', {}, clock(f.at)))));
  const more = hour.fails.length - rows.length;
  $('hour').replaceChildren(bars, axis ?? '', rows.length ? h('ul', { class: 'fails' }, ...rows) : h('p', { class: 'clear' }, '這一小時沒有檢查沒過。'), more > 0 ? h('p', { class: 'aside' }, `還有 ${more} 組沒過，在比較早的時候。`) : '');
}


const STEPS = [
  ['verify', '做完了，等驗收', '等驗收'],
  ['merged', '做了一部分，等下一步', '做了一部分'],
  ['review', '審查中', '審查中'],
  ['doing', '在做', '在做'],
  ['todo', '排隊', '排隊'],
  ['paused', '暫停', '暫停'],
  ['watch', '先觀察', '先觀察'],
];
const CHECKING = new Set(['running', 'queued', 'empty']);

function stepWord(item, word) {
  if (item.stage === 'draft') return '草稿';
  if (CHECKING.has(item.stage)) return '檢查中';
  return GATES[item.stage]?.[1] ?? word;
}

function drawProgress({ progress }) {
  if (!progress) {
    console.info('[主控台] 資料裡沒有進度，收集程式可能還沒換新或還沒讀到');
    $('progress').replaceChildren(h('p', { class: 'clear' }, '暫時讀不到。'));
    return;
  }
  const { done, items } = progress;
  const open = new Set([...$('progress').querySelectorAll('details[open]')].map((d) => d.dataset.key));
  const figure = (name, n) => h('p', {}, h('span', {}, name), h('b', {}, n));
  const groups = STEPS.map(([id, name, word]) => ({ id, name, word, list: items.filter((i) => i.state === id) })).filter((g) => g.list.length);
  $('progress').replaceChildren(
    h('div', { class: 'totals' }, figure('總共', done + items.length), figure('做完', done), figure('剩下', items.length)),
    h('div', { class: 'segs', 'aria-hidden': 'true' },
      done ? h('i', { class: 'seg pass', vars: { '--n': done } }) : null,
      items.length ? h('i', { class: 'seg queue', vars: { '--n': items.length } }) : null),
    ...groups.map((g) =>
      h('details', { class: 'step', 'data-key': g.id, open: open.has(g.id) },
        h('summary', {}, h('span', {}, g.name), h('b', {}, g.list.length), h('small', {}, '張')),
        h('ul', {}, ...g.list.map((i) =>
          h('li', {}, link(`${REPO}/issues/${i.n}`, {}, h('b', {}, `#${i.n}`), h('span', {}, i.title), h('small', {}, stepWord(i, g.word)))))))));
}

function tickProgress() {
  const { progress, progressAt } = data;
  const title = progress?.title ?? '';
  const stale = progress !== null && serverNow() - progressAt > PROGRESS_STALE_MS;
  const old = stale || (progress !== null && !title);
  if (stale && !$('s-progress').classList.contains('is-old')) console.info(`[主控台] ${heading(title)}太久沒更新，上次讀到`, new Date(progressAt).toISOString());
  $('s-progress').classList.toggle('is-old', old);
  $('left').classList.toggle('is-old', old);
  setText($('progress-title'), heading(title));
  setText($('left-label'), leftLabel(title));
  const total = progress ? progress.done + progress.items.length : 0;
  const percent = total ? `議題做完 ${Math.floor((progress.done / total) * 100)}%` : '';
  setText($('progress-note'), progress ? progressNote({ title, stale, at: progressAt, percent, clock }) : '');
}


function drawRelease({ release }) {
  if (!release) {
    console.info('[主控台] 資料裡沒有發版進度，收集程式可能還沒換新或還沒讀到');
    $('release').replaceChildren(h('p', { class: 'clear' }, '暫時讀不到。'));
    return;
  }
  const open = new Set([...$('release').querySelectorAll('details[open]')].map((d) => d.dataset.key));
  const counted = release.packs.filter((p) => p.counts);
  const skipped = release.packs.filter((p) => !p.counts);
  const figure = (name, value) => h('p', {}, h('span', {}, name), h('b', {}, value));
  const row = (p) =>
    h('details', { class: `step${p.counts ? '' : ' is-skipped'}`, 'data-key': String(p.n), open: open.has(String(p.n)) },
      h('summary', {}, h('span', {}, `合併包 #${p.n}`), h('b', {}, p.prs.length), h('small', {}, p.counts ? '張' : '張，不算')),
      h('ul', {}, ...(p.prs.length
        ? p.prs.map((i) => h('li', {}, link(prUrl(i.n), {}, h('b', {}, `#${i.n}`), h('span', {}, i.title))))
        : [h('li', {}, link(prUrl(p.n), {}, h('span', {}, '讀不到這一包裡有哪幾張，點開看合併包')))])));
  $('release').replaceChildren(
    h('div', { class: 'totals' }, figure('目前版號', release.version), figure('下一版', release.next), figure('算數的包', `${counted.length}／${release.need} 包`)),
    h('div', { class: 'segs', 'aria-hidden': 'true' },
      counted.length ? h('i', { class: 'seg pass', vars: { '--n': counted.length } }) : null,
      counted.length < release.need ? h('i', { class: 'seg queue', vars: { '--n': release.need - counted.length } }) : null),
    ...(release.packs.length ? [...counted, ...skipped].map(row) : [h('p', { class: 'clear' }, '上一版之後還沒有新的合併包。')]),
    skipped.length ? h('p', { class: 'aside' }, '標「不算」的包只改了測試、檢查流程或文件，不計入門檻。') : '');
}

function tickRelease() {
  const { release, releaseAt } = data;
  const old = release !== null && serverNow() - releaseAt > RELEASE_STALE_MS;
  if (old && !$('s-release').classList.contains('is-old')) console.info('[主控台] 發版進度太久沒更新，上次讀到', new Date(releaseAt).toISOString());
  $('s-release').classList.toggle('is-old', old);
  const counted = release ? release.packs.filter((p) => p.counts).length : 0;
  setText($('release-note'), old ? `資料停在 ${clock(releaseAt)}` : release ? `${release.version} → ${release.next}，${counted}／${release.need} 包` : '');
}

const PARTS = { now: [drawOwn, drawMachines, drawQueue], prs: [drawPrs], pack: [drawPack], main: [drawMain], hour: [drawHour], progress: [drawProgress], release: [drawRelease] };

function draw() {
  for (const [key, fns] of Object.entries(PARTS)) {
    const sig = JSON.stringify(data[key]);
    if (drawn[key] === sig) continue;
    fns.forEach((fn) => fn(data));
    drawn = { ...drawn, [key]: sig };
  }
  drawLamps(data);
  setText($('n-run'), String(data.now.running.length));
  setText($('n-queue'), String(data.now.queued.length));
  $('left').hidden = !data.progress;
  if (data.progress) setText($('n-left'), String(data.progress.items.length));
  for (const id of ['board', 'headline', 'lamps', 'key']) $(id).hidden = false;
  document.title = `${data.now.running.length} 跑 ${data.now.queued.length} 排｜ASN 主控台`;
}

function tick() {
  const alarm = $('alarm');
  if (!data) {
    setText($('stamp-text'), link_ === 'lost' ? '連不上' : '正在連線');
    setText($('verdict'), link_ === 'lost' ? '暫時讀不到資料，請檢查手機網路；恢復後會自己接上。' : link_ === 'empty' ? '還沒有資料，工作機可能還沒開。' : '');
    return;
  }
  const stale = isStale();
  document.body.classList.toggle('stale', stale);
  const at = data.updatedAt;
  const message = alarmText({ stale, at, lost: link_ === 'lost', shortUntil: data.shortUntil, now: serverNow() });
  alarm.hidden = !message;
  setText(alarm, message);
  setText($('stamp-text'), `最後更新 ${clock(at)}（${ago(serverNow() - at)}）`);
  setText($('verdict'), stale ? '下面是停住那一刻的樣子，不是現在。' : verdictText(data.now, viewNow(), byKind));
  const t = viewNow();
  tickMachines(t);
  tickWaits(t);
  tickProgress();
  tickRelease();
}

subscribe({
  onData(raw) {
    if (!raw) {
      link_ = 'empty';
    } else {
      data = normalize(raw);
      draw();
    }
    tick();
  },
  onLink(state) {
    link_ = state;
    tick();
  },
});
setInterval(tick, 1000);
tick();
