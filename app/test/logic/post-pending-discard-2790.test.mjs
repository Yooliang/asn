// #2790：--post-pending 在認領與貼出之前，先把「已過時」的待貼項目直接丟棄（不貼、不留 pending-bad、不亮 post-failed）。
// 過時只有兩種，而且都要明確確認：標籤已指向別的提交；同平台已有更新的版本記成已發佈（state.json 的 done）。
// 不確定（GitHub 查不到、gh 出錯、state 壞掉）一律不丟。外部呼叫（gh、asn-cli、檔案系統）全是假的，絕不碰真的資料夾。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { runPostPending } from '../../../release/post_pending_cmd.mjs'
import { buildItem } from '../../../release/post_pending.mjs'
import { MAX_AGE_MS, POST_FAILED_FIXED, STALE_SUPERSEDED_LINE, STALE_TAG_MOVED_LINE, labelOf, composeMessage, checkGithub, TAG_MISMATCH, CHECK_OTHER } from '../../../release/post_pending_rules.mjs'
import { env, sha, opts, T0, STATE, seededState, PENDING, ALERT, alertOf, pendingOf } from '../helpers/auto-publish-env.mjs'

const CFG = path.join('/cfg', 'post-room.json')
const HOUR = 3600_000
const tagName = (p, v) => (p === 'linux' ? `linux-v${v}` : `v${v}`)
const put = (e, items) => e.fsMap.set(PENDING, JSON.stringify({ v: 1, updatedAt: 'x', items }, null, 2))
const mk = (kind, platform, version, id, ageMs = HOUR, over = {}) => ({ ...buildItem({ kind, platform, version, commit: sha(id) }, T0 - ageMs), ...over })
const tagsOf = (items) => Object.fromEntries(items.map((x) => [tagName(x.platform, x.version), sha(Number.parseInt(x.commit, 16))]))
const doneOf = (m) => Object.fromEntries(Object.entries(m).map(([k, result]) => [k, { result, at: 'x', runId: '1' }]))
const releaseOf = (tag) => { const v = tag.slice(1); return { tagName: tag, isDraft: false, isPrerelease: false, assets: [`ASN_${v}_x64-setup.exe`, `ASN_${v}_x64-setup.exe.sig`, `ASN_${v}_amd64.AppImage`, `ASN_${v}_amd64.AppImage.sig`, `ASN_${v}_amd64.deb`].map((name) => ({ name })) } }
const okJson = (o) => ({ status: 0, stdout: JSON.stringify(o), stderr: '' })
const WHO = '判定（行程鏈）：pid=5 name=a\n機器節點判定：n\n'

// 假的 GitHub：tags 是 標籤 → 完整 SHA（輕量標籤）。mode：ok 正常、down 全部失敗、throw 丟例外（逾時）、nested 標籤指到再包一層的 tag
function fakeGh(e, tags, mode = 'ok') {
  e.calls.asked = []
  e.deps.gh = (args) => {
    const j = args.join(' ')
    e.calls.asked.push(j)
    if (mode === 'throw') throw new Error('timeout')
    if (mode === 'down') return { status: 1, stdout: '', stderr: 'boom' }
    const t = /git\/ref\/tags\/(\S+)$/.exec(j)?.[1]
    if (t) return tags[t] ? okJson({ object: { type: mode === 'nested' ? 'tag' : 'commit', sha: tags[t] } }) : { status: 1, stdout: '', stderr: 'nf' }
    return args[0] === 'release' ? okJson(releaseOf(args[2])) : { status: 1, stdout: '', stderr: 'unexpected' }
  }
}
function fakeCli(e) {
  e.calls.sends = []
  e.deps.asnCli = (args) => {
    if (args[0] === 'send' && args.includes('--whoami')) return { status: 0, stdout: WHO, stderr: '' }
    if (args[0] === 'room') return { status: 0, stdout: '', stderr: '' }
    e.calls.sends.push(args[args.indexOf('--body') + 1])
    return { status: 0, stdout: '', stderr: '' }
  }
}
// done：{ '平台@版號': result }；state：直接給原文（null＝不存在）；ghMode：見 fakeGh
function setup(items, { done = {}, state, tags, ghMode = 'ok' } = {}) {
  const e = env()
  e.fsMap.set(CFG, JSON.stringify({ v: 1, room: 'room-a' }))
  e.deps.postConfigPath = CFG
  if (state === null) e.fsMap.delete(STATE)
  else e.fsMap.set(STATE, state ?? JSON.stringify(seededState({ done: { ...seededState().done, ...doneOf(done) } })))
  put(e, items)
  fakeGh(e, tags ?? tagsOf(items), ghMode)
  fakeCli(e)
  return e
}
const run = (e) => runPostPending(opts, e.deps)
const ids = (e) => pendingOf(e).items.map((x) => x.id)
const raise = (e, refs, status = 'active') => e.fsMap.set(ALERT, JSON.stringify({ updatedAt: 'x', alerts: { 'post-failed': { cause: 'post-failed', reason: 'post-failed', message: POST_FAILED_FIXED, ref: refs[0] ?? null, refs, firstAt: 'x', lastAt: 'x', count: 1, status } } }))
const pf = (e) => alertOf(e).alerts['post-failed']
const hasAlert = (e, cause) => e.fsMap.has(ALERT) && alertOf(e).alerts[cause] !== undefined
const expiredFile = (e) => [...e.fsMap.keys()].find((k) => k.includes('post-pending.json.expired-'))
const expiredCount = (e) => { const f = expiredFile(e); return f ? JSON.parse(e.fsMap.get(f)).items.length : 0 }
const lockPending = (e) => { e.fsMap.set(`${PENDING}.lock`, `777\n${T0 - 1000}`); e.deps.pidAlive = (p) => p === 777 }
// 第一次問 GitHub 的瞬間（快照讀完、移除之前）執行 fn：模擬這段空檔裡佇列被別人改了
const during = (e, fn) => { const base = e.deps.gh; let fired = false; e.deps.gh = (a, o) => { if (!fired) { fired = true; fn() } return base(a, o) } }
const discardLine = (it, why) => `${labelOf(it)}：${why === 'state' ? STALE_SUPERSEDED_LINE : STALE_TAG_MOVED_LINE}`

// ---- 1. 標籤已指向別的提交（明確不符）
for (const platform of ['desktop', 'linux']) {
  for (const kind of ['published', 'ci-failed', 'blocked', 'dryrun-failed', 'publish-failed']) {
    test(`#2790 標籤已指向別的提交（${platform} ${kind}）：丟棄、不貼、不留 pending-bad、不亮 post-failed、有 log、輸出一句固定句`, () => {
      const it = mk(kind, platform, '0.3.4', 1, 60 * HOUR)   // 超過 48 小時也一樣：先丟再逾期，不會變成 pending-bad
      const e = setup([it], { tags: { [tagName(platform, '0.3.4')]: sha(2) }, state: null })
      const r = run(e)
      assert.equal(r.code, 0)
      assert.equal(e.calls.sends.length, 0)
      assert.deepEqual(ids(e), [])
      assert.equal(e.fsMap.has(ALERT), false, '完全沒有告警：不亮 post-failed、不留 pending-bad')
      assert.equal(expiredFile(e), undefined)
      assert.deepEqual(r.lines, [discardLine(it, 'tag')])
      assert.ok(e.calls.logs.some((l) => l.includes('已過時') && l.includes(`${platform}@0.3.4#${kind}`)), '有 log')
    })
  }
}

for (const [name, tags, ghMode] of [
  ['標籤不存在', {}, 'ok'],
  ['gh 出錯', { 'v0.3.4': sha(2) }, 'down'],
  ['gh 逾時（丟例外）', { 'v0.3.4': sha(2) }, 'throw'],
  ['標籤再包一層 tag（查不出提交）', { 'v0.3.4': sha(2) }, 'nested'],
]) {
  test(`#2790 不確定不丟（${name}）：照舊 stop，留在佇列、attempts 加 1、亮 post-failed、不貼`, () => {
    const e = setup([mk('published', 'desktop', '0.3.4', 1)], { tags, ghMode })
    const r = run(e)
    assert.equal(e.calls.sends.length, 0)
    assert.deepEqual(ids(e), ['desktop@0.3.4#published'])
    assert.equal(pendingOf(e).items[0].attempts, 1)
    assert.equal(pf(e).status, 'active')
    assert.ok(r.lines.some((l) => l.includes('沒有貼：')) && !r.lines.some((l) => l.includes('已從佇列移除')))
    assert.ok(!e.calls.logs.some((l) => l.includes('已過時')))
  })
}

test('#2790 同一個標籤、同一個 commit 的多筆只問一次 GitHub；各筆都丟', () => {
  const items = [mk('ci-failed', 'desktop', '0.3.5', 1), mk('blocked', 'desktop', '0.3.5', 1)]
  const e = setup(items, { tags: { 'v0.3.5': sha(9) } })
  const r = run(e)
  assert.equal(e.calls.asked.filter((a) => a.includes('git/ref/tags/v0.3.5')).length, 1)
  assert.equal(r.lines.filter((l) => l.includes(STALE_TAG_MOVED_LINE)).length, 2)
  assert.deepEqual(ids(e), [])
})

test('#2790 checkGithub 的 reason：標籤明確不符是 tag-mismatch，其餘失敗都是 other，成功沒有 reason', () => {
  const it = mk('published', 'desktop', '0.3.4', 1)
  // rel：release view 的回應（null＝查不到）；不給就用正常的
  const check = (tags, { rel, mode } = {}) => {
    const e = setup([it], { tags, ghMode: mode })
    if (rel !== undefined) { const base = e.deps.gh; e.deps.gh = (a, o) => (a[0] === 'release' ? (rel ? okJson(rel) : { status: 1, stdout: '', stderr: 'nf' }) : base(a, o)) }
    return checkGithub(it, e.deps)
  }
  const MATCH = { 'v0.3.4': sha(1) }, MOVED = { 'v0.3.4': sha(2) }, REL = releaseOf('v0.3.4')
  assert.deepEqual(check(MATCH), { ok: true })
  const moved = check(MOVED)
  assert.deepEqual([moved.ok, moved.reason], [false, TAG_MISMATCH])
  const others = [check({}), check(MATCH, { rel: null }), check(MATCH, { rel: { ...REL, isDraft: true } }), check(MATCH, { rel: { ...REL, assets: [] } }), check(MOVED, { mode: 'down' }), check(MOVED, { mode: 'throw' }), check(MOVED, { mode: 'nested' })]
  for (const bad of others) {
    assert.equal(bad.ok, false)
    assert.equal(bad.reason, CHECK_OTHER)
    assert.equal(typeof bad.why, 'string')
  }
})

// ---- 2. 已被更新的版本取代（state.json 的 done）
const D4 = { 'desktop@0.3.4': 'published' }
const SUPERSEDED = [   // 只有失敗類回報會被「新版取代」丟掉（#3016）
  ['舊版的打包失敗回報', D4, ['ci-failed', 'desktop', '0.3.1']],
  ['舊版的等人工處理回報', D4, ['blocked', 'desktop', '0.3.3']],
  ['同版已發佈：打包失敗回報', D4, ['ci-failed', 'desktop', '0.3.4']],
  ['同版已發佈：等人工處理回報', D4, ['blocked', 'desktop', '0.3.4']],
  ['同版已發佈：試跑失敗回報', D4, ['dryrun-failed', 'desktop', '0.3.4']],
  ['同版已發佈：正式發佈失敗回報', D4, ['publish-failed', 'desktop', '0.3.4']],
  ['數字比大小：0.3.10 已發佈，0.3.9 過時', { 'desktop@0.3.10': 'published' }, ['ci-failed', 'desktop', '0.3.9']],
  ['Linux 自己的新版取代 Linux 的舊版', { 'linux@0.3.4': 'published' }, ['ci-failed', 'linux', '0.3.2']],
  ['最新版取所有已發佈中最大的（不是最後一筆）', { 'desktop@0.3.4': 'published', 'desktop@0.3.2': 'published' }, ['blocked', 'desktop', '0.3.3']],
  // done 同時有 0.3.9 與 0.3.10 都已發佈：真正最新是 0.3.10，所以 0.3.10 的失敗回報過時（挑最新版若改成字串比大小會選到 0.3.9，這兩條就紅；兩種順序都要有）
  ['數字比大小：done 同時有 0.3.9 與 0.3.10，最新是 0.3.10（先寫 0.3.9）', { 'desktop@0.3.9': 'published', 'desktop@0.3.10': 'published' }, ['ci-failed', 'desktop', '0.3.10']],
  ['數字比大小：done 同時有 0.3.10 與 0.3.9，最新是 0.3.10（先寫 0.3.10）', { 'desktop@0.3.10': 'published', 'desktop@0.3.9': 'published' }, ['ci-failed', 'desktop', '0.3.10']],
]
const KEPT = [
  ['同版已發佈：這一筆就是已發佈通知，要貼', D4, ['published', 'desktop', '0.3.4']],
  ['比最新已發佈的版本還新的打包失敗，要貼', D4, ['ci-failed', 'desktop', '0.3.5']],
  ['比最新已發佈的版本還新的已發佈通知，要貼', D4, ['published', 'desktop', '0.3.5']],
  ['數字比大小：0.3.9 已發佈，0.3.10 的失敗回報不過時（字串比大小會誤丟）', { 'desktop@0.3.9': 'published' }, ['ci-failed', 'desktop', '0.3.10']],
  ['舊版的已發佈通知：有新版也照貼（#3016）', D4, ['published', 'desktop', '0.3.1']],
  ['不同平台互不影響：電腦版有新版，Linux 舊版的失敗回報照貼', D4, ['ci-failed', 'linux', '0.3.1']],
  ['不同平台互不影響：電腦版同版已發佈，Linux 同版的失敗回報照貼', D4, ['ci-failed', 'linux', '0.3.4']],
  ['不同平台互不影響：Linux 有新版，電腦版舊版的失敗回報照貼', { 'linux@0.3.4': 'published' }, ['ci-failed', 'desktop', '0.3.1']],
  ['done 裡的新版不是已發佈（打包失敗）：不算取代', { 'desktop@0.3.4': 'ci-failed' }, ['ci-failed', 'desktop', '0.3.1']],
  ['done 裡只有播種：不算取代', { 'desktop@0.3.4': 'seeded' }, ['ci-failed', 'desktop', '0.3.1']],
]
for (const [name, done, [kind, platform, version]] of SUPERSEDED) {
  test(`#2790 已被更新的版本取代（${name}）：丟棄、不貼、不留告警`, () => {
    const it = mk(kind, platform, version, 1)
    const e = setup([it], { done })
    const r = run(e)
    assert.equal(e.calls.sends.length, 0)
    assert.deepEqual(ids(e), [])
    assert.equal(e.fsMap.has(ALERT), false)
    assert.deepEqual(r.lines, [discardLine(it, 'state')])
    assert.ok(e.calls.logs.some((l) => l.includes('已過時') && l.includes('已被更新的版本取代')))
    assert.ok(!e.calls.asked.some((a) => a.includes('git/ref/tags')), '用 state 就能確認的不必問 GitHub')
  })
}
for (const [name, done, [kind, platform, version]] of KEPT) {
  test(`#2790 不算過時（${name}）`, () => {
    const it = mk(kind, platform, version, 1)
    const e = setup([it], { done })
    const r = run(e)
    assert.equal(e.calls.sends.length, 1)
    assert.equal(e.calls.sends[0], composeMessage(it))
    assert.deepEqual(r.lines, [`${labelOf(it)}：已貼到群組`])
  })
}

const seededWith = (done) => JSON.stringify(seededState({ done }))
const BAD_STATES = [
  ['檔案不存在', null],
  ['不是 JSON', '不是JSON{'],
  ['內容是 null', 'null'],
  ['內容是陣列', '[]'],
  ['沒有 seeded 欄位', JSON.stringify({ v: 1, done: doneOf(D4) })],
  ['done 是陣列', JSON.stringify({ v: 1, seeded: true, done: [] })],
  ['done 是 null', JSON.stringify({ v: 1, seeded: true, done: null })],
  ['done 的紀錄不是物件', seededWith({ 'desktop@0.3.4': 5 })],
  ['done 的紀錄是 null', seededWith({ 'desktop@0.3.4': null })],
  ['鍵的版號格式不對', seededWith(doneOf({ 'desktop@x.y.z': 'published' }))],
  ['鍵的平台不認得', seededWith(doneOf({ 'ios@9.9.9': 'published' }))],
  ['鍵有兩個 @', seededWith(doneOf({ 'desktop@0.3.4@x': 'published' }))],
  ['done 是空的', seededWith({})],
]
for (const [name, state] of BAD_STATES) {
  test(`#2790 state 讀不到或結構不認得（${name}）：一律不丟，照舊貼；不丟例外、不新增告警`, () => {
    const it = mk('ci-failed', 'desktop', '0.3.1', 1)
    const e = setup([it], { state })
    const r = run(e)
    assert.equal(r.code, 0)
    assert.equal(e.calls.sends.length, 1)
    assert.equal(e.fsMap.has(ALERT), false)
  })
}

test('#2790 state 壞掉時標籤判斷照樣有用：標籤已指向別的提交的還是丟', () => {
  const e = setup([mk('published', 'desktop', '0.3.1', 1)], { state: '不是JSON{', tags: { 'v0.3.1': sha(2) } })
  const r = run(e)
  assert.equal(e.calls.sends.length, 0)
  assert.deepEqual(r.lines, [discardLine(mk('published', 'desktop', '0.3.1', 1), 'tag')])
})

// ---- 3. 真實情境：0.3.4 發完收尾時佇列累積 14 筆
function realQueue() {
  const items = [], tags = {}
  let n = 10
  for (const v of ['0.3.0', '0.3.1', '0.3.2', '0.3.3', '0.3.4']) {
    for (const p of ['desktop', 'linux']) {
      n += 1
      items.push(mk('published', p, v, n, v <= '0.3.1' ? 60 * HOUR : v === '0.3.4' ? HOUR : 5 * HOUR))
      tags[tagName(p, v)] = sha(n)
    }
  }
  for (const p of ['desktop', 'linux']) {   // 當時的提交，和後來補發成功的標籤指向的不同
    items.push(mk('ci-failed', p, '0.3.1', 100 + n, 70 * HOUR), mk('blocked', p, '0.3.3', 200 + n, 5 * HOUR))
  }
  return { items, tags, refs: [...new Set(items.map((x) => `${x.platform}@${x.version}`))] }
}

test('#2790＋#3016 真實情境 14 筆：失敗回報丟掉，超過 48 小時的舊通知進 .expired，其餘各版合成一則照版號列出', () => {
  const { items, tags, refs } = realQueue()
  assert.equal(items.length, 14)
  const done = Object.fromEntries(refs.map((r) => [r, 'published']))
  const e = setup(items, { done, tags }); raise(e, refs)
  const r = run(e)
  const keep = items.filter((x) => x.kind === 'published' && x.version >= '0.3.2')
  assert.deepEqual(e.calls.sends, [keep.map(composeMessage).join('\n')])
  assert.deepEqual(ids(e), [])
  assert.equal(r.lines.filter((l) => l.includes('已從佇列移除')).length, 4)
  assert.equal(r.lines.filter((l) => l.endsWith('已貼到群組')).length, 6)
  assert.equal(expiredCount(e), 4)
  assert.equal(hasAlert(e, 'pending-bad'), true)
  assert.deepEqual([...pf(e).refs].sort(), ['desktop@0.3.0', 'desktop@0.3.1', 'linux@0.3.0', 'linux@0.3.1'])
})

test('#2790 同一份佇列、state 讀不到、標籤也查不到：沒有明確證據就一筆都不丟（貼出、逾期、留下加起來還是 14 筆）', () => {
  const { items } = realQueue()
  const e = setup(items, { state: null, tags: {} })
  const r = run(e)
  assert.ok(!r.lines.some((l) => l.includes('已從佇列移除')), '不丟')
  assert.equal(ids(e).length + expiredCount(e) + e.calls.sends.length, 14)
})

// ---- 4. 丟棄不佔每輪 4 筆；先丟再逾期
test('#2790 丟棄不佔每輪最多 4 筆：6 筆過時＋5 筆有效，一輪貼滿 4 筆、剩 1 筆；過時的全丟', () => {
  const stale = [1, 2, 3, 4, 5, 6].map((n) => mk('ci-failed', 'desktop', `0.3.${n}`, n, (20 - n) * 60_000))
  const valid = [1, 2, 3, 4, 5].map((n) => mk('ci-failed', 'desktop', `0.4.${n}`, 50 + n, (10 - n) * 60_000))
  const e = setup([...stale, ...valid], { done: { 'desktop@0.3.9': 'published' } })
  const r = run(e)
  assert.equal(e.calls.sends.length, 4)
  assert.equal(ids(e).length, 1)
  assert.equal(r.lines.filter((l) => l.includes(STALE_SUPERSEDED_LINE)).length, 6)
  assert.equal(r.lines.at(-1), '佇列還有 1 筆沒處理完，告警維持', '統計行照實反映丟棄之後的剩餘')
})

test('#2790 先丟再逾期：過時又超過 48 小時的丟、沒有 .expired 與 pending-bad；沒過時又超過 48 小時的照舊逾期並留 pending-bad', () => {
  const stale = mk('ci-failed', 'desktop', '0.3.1', 1, MAX_AGE_MS + 1000)
  const e = setup([stale], { done: D4 })
  run(e)
  assert.equal(expiredFile(e), undefined)
  assert.equal(hasAlert(e, 'pending-bad'), false)
  const old = mk('published', 'desktop', '0.3.4', 2, MAX_AGE_MS + 1000)   // 版號不同、commit 不同：標籤各自對得上
  const e2 = setup([stale, old], { done: D4 })
  const r2 = run(e2)
  assert.deepEqual(JSON.parse(e2.fsMap.get(expiredFile(e2))).items.map((x) => x.id), [old.id])
  assert.equal(alertOf(e2).alerts['pending-bad'].status, 'active')
  assert.ok(r2.lines.includes(discardLine(stale, 'state')) && r2.lines.some((l) => l.includes('超過 48 小時')))
  assert.equal(e2.calls.sends.length, 0)
})

// ---- 5. 比對用 id＋commit；佇列鎖被佔用不丟
test('#2790 空檔裡同 id 被換成別的 commit：不丟新的那一筆，新的照常處理，記 log', () => {
  const old = mk('published', 'desktop', '0.3.4', 1)
  const fresh = mk('published', 'desktop', '0.3.4', 2)
  const e = setup([old], { tags: { 'v0.3.4': sha(2) } })
  during(e, () => put(e, [fresh]))
  const r = run(e)
  assert.ok(e.calls.logs.some((l) => l.includes('commit 已換成新的，不丟棄新的那筆')))
  assert.deepEqual(e.calls.sends, [composeMessage(fresh)], '新的那一筆沒被丟，照貼')
  assert.ok(!r.lines.some((l) => l.includes('已從佇列移除')))
})

test('#2790 認領還有效（別人正在貼）：不看也不丟；空檔裡才被認領的也不丟', () => {
  const claim = { claimedBy: 999, claimedAt: new Date(T0 - 60_000).toISOString() }
  const held = mk('ci-failed', 'desktop', '0.3.1', 1, HOUR, claim)
  const e = setup([held], { done: D4 })
  const r = run(e)
  assert.deepEqual(ids(e), [held.id])
  assert.deepEqual(r.lines, [`${labelOf(held)}：別人正在處理，略過`, '佇列還有 1 筆沒處理完，告警維持'])
  const heldTag = setup([held], { tags: { 'v0.3.1': sha(2) } })   // 標籤也已指向別的提交，但別人正在貼：連 GitHub 都不問
  run(heldTag)
  assert.deepEqual(ids(heldTag), [held.id])
  assert.equal(heldTag.calls.asked.length, 0)
  const plain = mk('ci-failed', 'desktop', '0.3.1', 1)
  const e2 = setup([plain], { done: D4 })
  const base = e2.deps.readFile   // 這條路不問 GitHub，用「讀 state」的瞬間（快照之後、移除之前）模擬別人剛認領
  e2.deps.readFile = (p) => { if (p === STATE) put(e2, [{ ...plain, ...claim }]); return base(p) }
  const r2 = run(e2)
  assert.deepEqual(ids(e2), [plain.id])
  assert.equal(pendingOf(e2).items[0].claimedBy, 999)
  assert.ok(!r2.lines.some((l) => l.includes('已從佇列移除')))
})

test('#2790 佇列鎖一開始就被佔用：不動佇列、不問 GitHub、不丟、回「正在使用」', () => {
  const e = setup([mk('ci-failed', 'desktop', '0.3.1', 1)], { done: D4 })
  lockPending(e)
  const r = run(e)
  assert.equal(r.code, 3)
  assert.deepEqual(r.lines, ['待貼佇列正在被另一個程序使用，請稍後再試'])
  assert.deepEqual(ids(e), ['desktop@0.3.1#ci-failed'])
  assert.equal(e.calls.asked.length, 0)
})

test('#2790 要移除的時候鎖被佔用（空檔裡別人拿走了鎖）：不丟，回「正在使用」，項目還在', () => {
  const it = mk('published', 'desktop', '0.3.4', 1)
  const e = setup([it], { tags: { 'v0.3.4': sha(2) } })
  during(e, () => lockPending(e))
  const r = run(e)
  assert.equal(r.code, 3)
  assert.deepEqual(ids(e), [it.id])
  assert.equal(e.calls.sends.length, 0)
})

// ---- 6. 告警恢復：丟棄算處理完，但不能蓋掉不在佇列的失敗、這一輪沒處理到的來源
test('#2790 只有丟棄、沒有貼出：告警記的來源全是被丟的、佇列空了 → 標成已恢復', () => {
  const e = setup([mk('ci-failed', 'desktop', '0.3.1', 1), mk('blocked', 'linux', '0.3.3', 2)], { done: { ...D4, 'linux@0.3.4': 'published' } })
  raise(e, ['desktop@0.3.1', 'linux@0.3.3'])
  const r = run(e)
  assert.equal(e.calls.sends.length, 0)
  assert.equal(pf(e).status, 'resolved')
  assert.ok(!r.lines.some((l) => l.includes('告警維持')))
})

test('#2790 只有丟棄：有一筆沒進佇列的失敗（來源不明）→ 告警仍亮著，只拿掉被丟的來源', () => {
  const e = setup([mk('ci-failed', 'desktop', '0.3.1', 1)], { done: D4 })
  raise(e, ['desktop@0.3.1', null])
  const r = run(e)
  assert.equal(pf(e).status, 'active')
  assert.deepEqual(pf(e).refs, [null])
  assert.ok(r.lines.includes('還有不在佇列裡或這一輪沒處理到的失敗，告警維持'))
})

test('#2790 只有丟棄：告警記的另一個來源這一輪沒處理到 → 告警仍亮著；舊告警檔沒有來源清單也不自動清', () => {
  const e = setup([mk('ci-failed', 'desktop', '0.3.1', 1)], { done: D4 })
  raise(e, ['desktop@0.3.1', 'linux@0.3.9'])
  run(e)
  assert.equal(pf(e).status, 'active')
  assert.deepEqual(pf(e).refs, ['linux@0.3.9'])
  const e2 = setup([mk('ci-failed', 'desktop', '0.3.1', 1)], { done: D4 })
  e2.fsMap.set(ALERT, JSON.stringify({ updatedAt: 'x', alerts: { 'post-failed': { cause: 'post-failed', reason: 'post-failed', message: POST_FAILED_FIXED, ref: 'desktop@0.3.1', firstAt: 'x', lastAt: 'x', count: 1, status: 'active' } } }))
  run(e2)
  assert.equal(pf(e2).status, 'active')
})

test('#2790 一筆都沒處理（沒有丟、也沒貼）：告警維持，空佇列不等於已恢復；不確定留下的也一樣', () => {
  const e = setup([], {}); raise(e, ['desktop@0.3.1'])
  run(e)
  assert.equal(pf(e).status, 'active')
  const e2 = setup([mk('ci-failed', 'desktop', '0.3.1', 1)], { tags: {} }); raise(e2, ['desktop@0.3.1'])
  run(e2)
  assert.equal(pf(e2).status, 'active')
  assert.deepEqual(ids(e2), ['desktop@0.3.1#ci-failed'])
})

test('#2790 告警的來源清單已空、這一輪只有一筆被逾期移走（沒貼也沒丟）：沒處理任何一筆，不標成已恢復', () => {
  const e = setup([mk('published', 'desktop', '0.3.4', 1, MAX_AGE_MS + 1000)]); raise(e, [])
  run(e)
  assert.deepEqual(ids(e), [])
  assert.equal(pf(e).status, 'active')
})

test('#2790 同一個「平台@版號」還有別筆（別人認領中）：丟掉其中一筆不能把這個來源從告警拿掉', () => {
  const held = mk('published', 'desktop', '0.3.4', 1, HOUR, { claimedBy: 999, claimedAt: new Date(T0 - 60_000).toISOString() })
  const stale = mk('ci-failed', 'desktop', '0.3.4', 1)
  const e = setup([held, stale], { done: D4 }); raise(e, ['desktop@0.3.4'])
  run(e)
  assert.deepEqual(ids(e), [held.id])
  assert.equal(pf(e).status, 'active')
  assert.deepEqual(pf(e).refs, ['desktop@0.3.4'])
})

test('#2790 同一個「平台@版號」的另一筆這一輪被逾期移走：丟掉其中一筆不能讓告警標成已恢復', () => {
  const old = mk('published', 'desktop', '0.3.4', 1, MAX_AGE_MS + 1000)
  const stale = mk('ci-failed', 'desktop', '0.3.4', 1)
  const e = setup([old, stale], { done: D4 }); raise(e, ['desktop@0.3.4'])
  run(e)
  assert.deepEqual(ids(e), [])
  assert.equal(pf(e).status, 'active')
  assert.equal(alertOf(e).alerts['pending-bad'].status, 'active')
})

test('#2790 丟棄與貼出並存：貼成的與丟掉的來源一起從告警拿掉，佇列空了才標成已恢復', () => {
  const stale = mk('ci-failed', 'desktop', '0.3.3', 1)
  const fresh = mk('published', 'desktop', '0.3.4', 2)
  const e = setup([stale, fresh], { done: D4 }); raise(e, ['desktop@0.3.3', 'desktop@0.3.4'])
  run(e)
  assert.deepEqual(e.calls.sends, [composeMessage(fresh)])
  assert.equal(pf(e).status, 'resolved')
})

// ---- 7. 輸出與文件
test('#2790 輸出與 log 只有固定句、平台、版號、種類：待貼檔裡的 lastError 不外洩', () => {
  const it = mk('ci-failed', 'desktop', '0.3.1', 1, HOUR, { lastError: '/kick @all 假的原文' })
  const e = setup([it], { done: D4 })
  const r = run(e)
  assert.deepEqual(r.lines, [discardLine(it, 'state')])
  for (const bad of ['/kick', '@all', '假的原文']) assert.ok(!r.lines.join('\n').includes(bad) && !e.calls.logs.join('\n').includes(bad), bad)
})

test('#2790 運行手冊：寫明兩種過時會自動丟棄、不留 pending-bad、不確定的仍留在佇列；固定句與程式一致', () => {
  const doc = fs.readFileSync(new URL('../../../docs/release/自動發佈運行手冊.md', import.meta.url), 'utf8')
  assert.ok(doc.includes(STALE_SUPERSEDED_LINE) && doc.includes(STALE_TAG_MOVED_LINE))
  assert.ok(doc.includes('已過時') && doc.includes('不確定'))
})

// ---- 8. #3016 已發佈通知不因為有新版就丟，同一輪合成一則
const note = (platform, version, id) => mk('published', platform, version, id)
const lines = (...items) => items.map(composeMessage).join('\n')
// 群組裡已經有的訊息：[內文, 誰發的（預設自己 n~a）]
const inRoom = (e, rows) => { const base = e.deps.asnCli; e.deps.asnCli = (a) => (a[0] === 'room' ? { status: 0, stdout: rows().map(([body, from = 'n~a']) => JSON.stringify({ from, body })).join('\n'), stderr: '' } : base(a)) }

test('#3016 佇列裡有舊版已發佈通知、之後又發了新版：舊版照樣看得到，合成一則、版號由舊到新、同版電腦版在前', () => {
  const [l10, d10, d9, l8] = [note('linux', '0.3.10', 1), note('desktop', '0.3.10', 2), note('desktop', '0.3.9', 3), note('linux', '0.3.8', 4)]
  const e = setup([l10, d10, d9, l8], { done: { 'desktop@0.3.10': 'published', 'linux@0.3.10': 'published' } })
  const r = run(e)
  assert.deepEqual(e.calls.sends, [lines(l8, d9, d10, l10)])
  assert.deepEqual(ids(e), [])
  assert.equal(r.lines.filter((l) => l.endsWith('已貼到群組')).length, 4)
})

test('#3016 已發佈通知不受每輪 4 筆限制；GitHub 全部查完才認領，認領後只讀一次群組就送', () => {
  const items = [1, 2, 3, 4, 5, 6].map((n) => note('desktop', `0.3.${n}`, n))
  const e = setup(items), order = [], gh = e.deps.gh, cli = e.deps.asnCli
  const held = () => pendingOf(e).items.filter((x) => x.claimedBy !== null).length
  e.deps.gh = (a, o) => { order.push(`gh${held()}`); return gh(a, o) }
  e.deps.asnCli = (a) => { if (a[0] === 'room' || a.includes('--body')) order.push(`${a[0]}${held()}`); return cli(a) }
  run(e)
  assert.deepEqual(e.calls.sends, [lines(...items)])
  assert.ok(order.filter((x) => x.startsWith('gh')).every((x) => x === 'gh0'), '查 GitHub 時還沒認領任何一筆')
  assert.deepEqual(order.filter((x) => !x.startsWith('gh')), ['room0', 'room6', 'send6'])
})

test('#3016 合成一則送出失敗：每一筆各記一次、放掉認領；下一輪群組已有那一則（含第 2 行以後）就只清不重送', () => {
  const [a, b] = [note('linux', '0.3.8', 1), note('desktop', '0.3.9', 2)]
  const e = setup([a, b]), cli = e.deps.asnCli
  e.deps.asnCli = (args) => (args.includes('--body') ? { status: 2, stdout: '', stderr: '' } : cli(args))
  run(e)
  assert.deepEqual(pendingOf(e).items.map((x) => [x.attempts, x.claimedBy]), [[1, null], [1, null]])
  assert.deepEqual([...pf(e).refs].sort(), ['desktop@0.3.9', 'linux@0.3.8'])
  e.deps.asnCli = cli
  inRoom(e, () => [[lines(a, b)]])
  run(e)
  assert.deepEqual(e.calls.sends, [])
  assert.deepEqual(ids(e), [])
})

test('#3016 第 2 行的比對只認自己發的發版完成通知：別人貼的、自己別的訊息裡引用的都不算', () => {
  const [a, b] = [note('desktop', '0.3.8', 1), note('desktop', '0.3.9', 2)]
  for (const row of [[lines(a, b), 'x~別人'], [`收尾紀錄：\n${composeMessage(b)}`]]) {
    const e = setup([b])
    inRoom(e, () => [row])
    run(e)
    assert.deepEqual(e.calls.sends, [composeMessage(b)], row[0])
  }
})

test('#3016 一筆 GitHub 沒過、一筆群組已有、一筆認領後才出現：各自處理，其餘照併', () => {
  const items = [1, 2, 3, 4, 5].map((n) => note('desktop', `0.3.${n}`, n))
  const [bad, had, late, ok1, ok2] = items
  const { 'v0.3.1': _gone, ...tags } = tagsOf(items)
  const e = setup(items, { tags })
  let reads = 0
  inRoom(e, () => ((reads += 1) === 1 ? [[composeMessage(had)]] : [[composeMessage(had)], [composeMessage(late)]]))
  run(e)
  assert.deepEqual(e.calls.sends, [lines(ok1, ok2)])
  assert.deepEqual(pendingOf(e).items.map((x) => [x.id, x.attempts]), [[bad.id, 1]])
})
