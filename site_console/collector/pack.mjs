import { fileURLToPath } from 'node:url';
import { boardOf, decide, describe, isFull, isOwnBranch, labeledOf, mails, memberOf, mergeMessage, newPack, numbersOf, OWN_PREFIX, packBody, packTitle, parseMode, readyAfter, refs, SIZE, toMember, toView, toWatch, withDefaults } from './pack-lib.mjs';
import { CAN_ALL, tipOf } from './pack-rules.mjs';
import { moreChecksQuery, moreFilesQuery, olderCommentsQuery, OWNER, packQuery, REPO as FULL_NAME, REPO_NAME } from './queries.mjs';
import { FREE_TURN } from './turn.mjs';

const REPO = `repos/${FULL_NAME}`;
const OPEN_BUDGET_MS = 120_000;
const SETTLE_MS = 8_000;
const RETRY_MS = 60_000;
const MAX_RETRY = 10;
const MAIL_TRIES = 3;
const KEEP_SENT = 50;
const KEEP_DENIED = 50;

const isDenied = ({ status, message }) => status === 403 && /workflow|not accessible by integration/i.test(message ?? '');

const WRITES = new Set(['open', 'resume', 'gone', 'merge', 'void']);

const MAX_PAGES = 30;
const contextsOf = (pr) => tipOf(pr)?.statusCheckRollup?.contexts;
const withContexts = (pr, contexts) => ({ ...pr, commits: { nodes: [{ commit: { ...tipOf(pr), statusCheckRollup: { contexts } } }] } });

const COMMENTS = {
  query: olderCommentsQuery,
  listOf: (pr) => pr.comments,
  pageOf: (got) => got.comments,
  cursor: ({ pageInfo }) => pageInfo?.hasPreviousPage && pageInfo.startCursor,
  idOf: (c) => c.id,
  join: (pr, page, fresh) => ({ ...pr, comments: { ...page, nodes: [...fresh, ...pr.comments.nodes] } }),
};
const CHECKS = {
  query: moreChecksQuery,
  listOf: contextsOf,
  pageOf: (got, pr) => (got.headRefOid === pr.headRefOid ? contextsOf(got) : null),
  cursor: ({ pageInfo }) => pageInfo?.hasNextPage && pageInfo.endCursor,
  idOf: (c) => c.databaseId,
  join: (pr, page, fresh) => withContexts(pr, { ...page, nodes: [...contextsOf(pr).nodes, ...fresh] }),
};
const FILES = {
  query: moreFilesQuery,
  listOf: (pr) => pr.files,
  pageOf: (got, pr) => (got.headRefOid === pr.headRefOid && got.files.totalCount === pr.files.totalCount ? got.files : null),
  cursor: ({ pageInfo }) => pageInfo?.hasNextPage && pageInfo.endCursor,
  idOf: (f) => f.path,
  join: (pr, page, fresh) => ({ ...pr, files: { ...page, nodes: [...pr.files.nodes, ...fresh] } }),
};

async function readAll(github, prs, { query, listOf, pageOf, cursor, idOf, join }) {
  const left = (pr) => {
    const list = listOf(pr);
    return list?.totalCount > list?.nodes.length && cursor(list);
  };
  let current = prs;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const missing = current.filter(left);
    if (!missing.length) return current;
    const { repository } = await github.graphql(query(missing.map((pr) => ({ number: pr.number, at: left(pr) }))));
    let grew = false;
    current = current.map((pr) => {
      const got = repository[`p${pr.number}`];
      const more = got && pageOf(got, pr);
      if (!left(pr) || !more) return pr;
      const known = new Set(listOf(pr).nodes.map(idOf));
      const fresh = more.nodes.filter((n) => !known.has(idOf(n)));
      grew ||= fresh.length > 0;
      return join(pr, more, fresh);
    });
    if (!grew) return current;
  }
  return current;
}

async function readDetails(github, numbers) {
  const view = toView((await github.graphql(packQuery(numbers))).repository);
  let prs = view.prs;
  for (const kind of [COMMENTS, CHECKS, FILES]) prs = await readAll(github, prs, kind);
  return { ...view, prs: await github.vouch(prs) };
}
export const readView = (github, overview, state, turn = 0) => readDetails(github, toWatch(overview, state, turn));

export function createPack({ github, config, store, notify, log, now, sleep, can = CAN_ALL, turn = FREE_TURN }) {
  let view = null;
  let labeled = [];
  let shown = null;
  let fails = 0;
  let pausedUntil = 0;
  let said = '';
  let badConfig = '';
  let releaser;

  const say = (msg) => {
    if (msg !== said) log('INFO', `合併包：${msg}`);
    said = msg;
  };

  async function readMode() {
    const { mode, error = '', ...rest } = parseMode(await config.read());
    releaser = rest.releaser;
    if (error && error !== badConfig) log('ERROR', `合併包：${error}，先當關著`);
    badConfig = error;
    return mode;
  }

  const load = () => withDefaults(store.load());
  const think = () => decide(view, load(), { ...can, releaser });
  const update = (patch) => store.save({ ...load(), ...patch });

  async function call(method, path, body, okay = [200, 201, 204]) {
    if (method !== 'GET') turn.check();
    const res = await github.rest(method, `${REPO}/${path}`, body);
    if (!okay.includes(res.status)) throw new Error(`GitHub 不收 ${method} ${path}（${res.status}）`);
    return res;
  }


  async function enqueue(key, text, n) {
    const { outbox, sent } = load();
    if (sent.includes(key) || outbox.some((m) => m.key === key)) return;
    await update({ outbox: [...outbox, { key, text, n, tries: 0 }] });
  }

  async function flush() {
    for (const mail of load().outbox) {
      const rest = () => load().outbox.filter((m) => m.key !== mail.key);
      const finish = () => update({ outbox: rest(), sent: [...load().sent, mail.key].slice(-KEEP_SENT) });
      try {
        await notify(mail.text, { key: mail.key, n: mail.n });
        await finish();
      } catch (e) {
        const tries = mail.tries + 1;
        log('ERROR', `合併包的通知第 ${tries} 次沒寄出去：${e.message}`);
        await (tries >= MAIL_TRIES ? finish() : update({ outbox: [...rest(), { ...mail, tries }] }));
      }
    }
  }


  async function dropBranch(branch) {
    if (!isOwnBranch(branch)) throw new Error(`不是自己開的分支，不刪：${branch}`);
    await call('DELETE', `git/refs/heads/${branch}`, undefined, [204, 404, 422]);
  }

  async function createPr(pack, prNodes) {
    const prs = pack.prs.map((m) => {
      const node = prNodes.find((p) => p.number === m.n);
      return { ...m, body: node?.body ?? '', closes: (node?.closingIssuesReferences.nodes ?? []).filter((i) => i.repository?.nameWithOwner === FULL_NAME).map((i) => i.number) };
    });
    const { data } = await call('POST', 'pulls', { title: packTitle(pack), head: pack.branch, base: 'main', body: packBody(prs) });
    await update({ pack: { ...pack, n: data.number } });
    log('INFO', `合併包：開了 #${data.number}，裡面是 ${refs(pack.prs)}`);
  }

  async function mergeAll(start, picked) {
    const until = now() + OPEN_BUDGET_MS;
    let pack = start;
    let clashed = [];
    for (const node of picked) {
      if (now() > until) throw new Error('併太久了，這一輪先收掉');
      const member = toMember(node);
      const res = await call('POST', 'merges', { base: pack.branch, head: member.head, commit_message: mergeMessage(member) }, [201, 204, 403, 409]);
      const { status, data } = res;
      if (isDenied(res)) {
        log('INFO', `合併包：#${member.n}@${member.head} GitHub 不准自動併，跳過，要人工合`);
        clashed = [...clashed, { n: member.n, head: member.head, main: pack.base, denied: true }];
      } else if (status === 403) throw new Error(`GitHub 暫時不收合併：${res.message}`);
      else if (status === 409) {
        log('INFO', `合併包：#${member.n}@${member.head} 衝突，跳過`);
        clashed = [...clashed, { n: member.n, head: member.head, main: pack.base }];
      } else if (status === 201) pack = { ...pack, head: data.sha, prs: [...pack.prs, member] };
      else pack = { ...pack, prs: [...pack.prs, member] };
    }
    return { pack, clashed };
  }

  async function open(picked, prNodes) {
    const { data: left } = await call('GET', `git/matching-refs/heads/${OWN_PREFIX}`);
    for (const branch of left.map((r) => r.ref.replace('refs/heads/', '')).filter(isOwnBranch)) await dropBranch(branch);

    const base = (await call('GET', 'git/ref/heads/main')).data.object.sha;
    const start = newPack(now(), base);
    const before = load().conflicts;
    const known = [...before.filter((c) => !c.denied && c.main === base), ...before.filter((c) => c.denied).slice(-KEEP_DENIED)];
    await update({ pack: start });
    await call('POST', 'git/refs', { ref: `refs/heads/${start.branch}`, sha: base });
    const { pack, clashed } = await mergeAll(start, picked);
    const moved = pack.head !== start.head;
    if (!moved || !isFull(pack)) {
      await dropBranch(pack.branch);
      await update({ pack: null, conflicts: [...known, ...clashed] });
      log('INFO', moved ? `合併包：只併得進 ${pack.prs.length} 張（${refs(pack.prs)}），不滿 ${SIZE} 張，這一包收掉` : '合併包：這幾張併不出新東西，這一包收掉');
      return;
    }
    const ready = { ...pack, phase: 'ready' };
    await update({ pack: ready, conflicts: [...known, ...clashed] });
    await createPr(ready, prNodes);
  }

  async function resume(pack, prNodes) {
    const discard = async (why) => {
      await dropBranch(pack.branch);
      await update({ pack: null });
      log('INFO', `合併包：${pack.branch} ${why}，收掉重來`);
    };
    if (pack.phase !== 'ready') return discard('沒有併完');
    const { data: found } = await call('GET', `pulls?state=all&head=${encodeURIComponent(`${OWNER}:${pack.branch}`)}&per_page=5`);
    if (found.length) return update({ pack: { ...pack, n: found[0].number } });
    const ref = await call('GET', `git/ref/heads/${pack.branch}`, undefined, [200, 404]);
    if (ref.data?.object.sha !== pack.head) return discard('跟記錄的不一樣');
    return createPr(pack, prNodes);
  }

  async function adopt(node) {
    let sha = node.headRefOid;
    let prs = [];
    for (let i = 0; i <= SIZE; i += 1) {
      const { data } = await call('GET', `git/commits/${sha}`);
      const member = memberOf(data);
      if (!member || (!member.sync && isFull({ prs }))) break;
      prs = [member, ...prs];
      sha = data.parents[0].sha;
    }
    const { status } = (await call('GET', `compare/${sha}...main`)).data;
    const clean = prs.length > 0 && ['ahead', 'identical'].includes(status);
    const pack = { name: node.headRefName.replace('pack/', ''), branch: node.headRefName, base: sha, phase: 'ready', head: node.headRefOid, n: node.number, prs, stopped: clean ? '' : '認不出包裡是哪幾張，可能有人推了別的東西' };
    await update({ pack });
    log('INFO', `合併包：認回 #${pack.n}，裡面是 ${refs(prs) || '（認不出來）'}`);
    if (!clean) await enqueue(`stopped:${pack.name}`, mails.stopped(pack), pack.n);
  }

  async function finishMerged(pack) {
    log('INFO', `合併包：#${pack.n} 已合進主線，裡面是 ${refs(pack.prs)}`);
    await enqueue(`merged:${pack.name}`, mails.merged(pack), pack.n);
    await update({ pack: null });
    await sleep(SETTLE_MS);
    const asked = pack.prs.map((m) => `p${m.n}:pullRequest(number:${m.n}){number state}`).join(' ');
    const { repository } = await github.graphql(`query{repository(owner:"${OWNER}",name:"${REPO_NAME}"){${asked}}}`);
    for (const p of Object.values(repository).filter((x) => x.state !== 'MERGED')) log('ERROR', `合併包：#${pack.n} 合了，但裡面的 #${p.number} 還是 ${p.state}，要人看`);
  }

  async function gone(pack) {
    const { data } = await call('GET', `pulls/${pack.n}`);
    if (data.merged) return finishMerged(pack);
    if (data.state === 'open') return undefined;
    await dropBranch(pack.branch);
    await update({ pack: null });
    return log('INFO', `合併包：#${pack.n} 被關掉了，下一輪重新挑`);
  }

  async function stop(pack, why) {
    const stopped = { ...pack, stopped: why };
    await update({ pack: stopped });
    await enqueue(`stopped:${stopped.name}`, mails.stopped(stopped), stopped.n);
  }

  async function merge(pack) {
    const again = decide(await readDetails(github, numbersOf(pack)), load(), { ...can, releaser });
    if (again.act !== 'merge') return log('INFO', `合併包：動手前再看一次，先不合：${describe(again)}`);
    if ((await readMode()) !== 'on') return log('INFO', '合併包：動手前再看一次，開關已經關掉，先不合');
    const res = await call('PUT', `pulls/${pack.n}/merge`, { merge_method: 'merge', sha: pack.head }, [200, 403]);
    if (isDenied(res)) return stop(pack, 'GitHub 不准自動合併這一包，要人工處理');
    if (res.status === 403) throw new Error(`GitHub 暫時不收合併：${res.message}`);
    return finishMerged(pack);
  }

  async function cancel(pack, why) {
    await call('PATCH', `pulls/${pack.n}`, { state: 'closed' });
    await dropBranch(pack.branch);
    await update({ pack: null });
    log('INFO', `合併包：#${pack.n} 作廢，${why}`);
  }

  async function act(d, prNodes) {
    if (d.pack?.n && !load().pack.n) await update({ pack: d.pack });
    if (d.main.state === 'green' && load().sent.includes('main')) await update({ sent: load().sent.filter((k) => k !== 'main') });
    if (d.act === 'open') return open(d.ride ? [d.ride, ...d.picked] : d.picked, prNodes);
    if (d.act === 'resume') return resume(d.pack, prNodes);
    if (d.act === 'adopt') return adopt(d.node);
    if (d.act === 'gone') return gone(d.pack);
    if (d.act === 'merge') return merge(d.pack);
    if (d.act === 'void') return cancel(d.pack, d.why);
    if (d.act === 'mainRed') return enqueue('main', mails.mainRed(d.failed));
    return d.act === 'stop' ? stop(d.pack, d.why) : undefined;
  }


  function failed(e) {
    fails += 1;
    pausedUntil = now() + RETRY_MS * Math.min(fails, MAX_RETRY);
    log('ERROR', `合併包第 ${fails} 次出錯，先不動：${e.message}`);
  }

  async function look(overview) {
    view = null;
    try {
      if ((await readMode()) === 'off') shown = null;
      else if (now() >= pausedUntil) {
        labeled = labeledOf(overview);
        const quiet = toWatch(overview, load()).length === 0 && !load().sent.includes('main');
        view = quiet ? { prs: [], commits: [] } : await readView(github, overview, load(), Math.floor(now() / 1000));
        shown = boardOf(think());
      }
    } catch (e) {
      failed(e);
    }
    return shown;
  }

  async function round() {
    if (!view) return;
    try {
      const mode = await readMode();
      if (mode === 'off') return;
      const d = think();
      if (mode === 'plan') {
        say(`（試算）${describe(d)}`);
        return;
      }
      const ready = readyAfter(view, labeled, load(), can);
      if (String(ready) !== String(load().ready)) await update({ ready });
      const writes = WRITES.has(d.act);
      const wait = writes ? await turn.take() : '';
      say(`${describe(d)}${wait && `\n  先不動手：${wait}`}`);
      if (!wait) {
        try {
          await act(d, view.prs);
        } finally {
          if (writes) await turn.done();
        }
      }
      await flush();
      fails = 0;
    } catch (e) {
      failed(e);
    }
  }

  return { look, round };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--plan')) {
    process.stderr.write('用法：node collector/pack.mjs --plan（只看這一輪會怎麼做）\n');
    process.exit(1);
  }
  const { printPlan } = await import('./pack-local.mjs');
  await printPlan(readView);
}
