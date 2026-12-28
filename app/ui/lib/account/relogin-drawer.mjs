// 手機「重新登入」專屬抽屜（#2557）：狀態與流程。畫面在 parts/relogin-drawer.mjs。node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri（後台指令由呼叫端傳進來）。
// 電腦端沒有改：送的還是同一個重新登入要求（setup_remote_request，mode 'relogin'），登入網址還是隨「要密碼」請求送來（secret_remote），
// 這裡只是把那兩條線接成一個四步的抽屜。授權碼只留在輸入欄與送出的參數，不存、不印。
import { LOGIN_HOSTS, countdownText, errorText, loginLinkHost, normalizeList, SECRET_MAX_BYTES, TEXT as SECRET_TEXT } from '../notice/secret-ask.mjs'
import { setupErrorText, setupLeadOf, setupStateOf, setupStep } from '../mobile/mobile-setup.mjs'
import { displayDeviceName } from '../device/device-known.mjs'
import { loginUrlState } from '../mobile/mobile-device-login.mjs'
import { AUTH_AGAIN_TEXT, AUTH_PROGRAM, AUTH_TIMED_OUT_TEXT, ENTRY_TEXT, FLOW_TEXT, KEY_TEXT, NEED_PAIR_TEXT, OLD_KEY_TEXT, SHORT_ID_RE, isCancelled, isNeedPair, shortIdMark } from './auth-words.mjs'

/** 電腦端送登入網址時填的程式名稱（agent_setup/phone.rs 的 PROGRAM；有測試比對） */
export const LOGIN_PROGRAM = 'Claude Code 登入'
export const LOGIN_PROGRAMS = Object.freeze([LOGIN_PROGRAM, AUTH_PROGRAM])
/** 電腦端回報「逾時」與「目前登入正常」的句子（agent_setup/setup.rs；有測試比對） */
export const TIMED_OUT_TEXT = '等太久了，登入逾時'
export const TIMED_OUT_TEXTS = Object.freeze([TIMED_OUT_TEXT, AUTH_TIMED_OUT_TEXT])
export const HEALTHY_TEXT = '這台電腦的 Claude 目前已經授權，不需要再授權'
export const OLD_HEALTHY_TEXT = '這台電腦的 Claude 目前登入正常，不需要重新登入'
export const HEALTHY_TEXTS = Object.freeze([HEALTHY_TEXT, OLD_HEALTHY_TEXT])
/** 電腦端「授權碼不完整、再要一次」時請求上的用途（agent_setup/phone.rs 的 PURPOSE_AGAIN；有測試比對，#2954） */
export const AGAIN_PURPOSE = '授權碼沒有貼完整：請回登入頁把授權碼整串重新複製（中間的 # 也要），再貼一次'
export const AGAIN_PURPOSES = Object.freeze([AGAIN_PURPOSE, AUTH_AGAIN_TEXT])
export const isAgainPurpose = purpose => AGAIN_PURPOSES.some(t => purpose === t || purpose.startsWith(`${t}（編號 `))
export const POLL_MS = 3000
/** 登入頁過期後最多自動重拿幾次 */
export const RENEW_MAX = 3

export const DRAWER_TEXT = Object.freeze({
  title: label => `${label} 授權 Claude`,
  prepare: label => `等 ${label} 準備授權頁`,
  prepareNote: '約 1 分鐘，好了自動下一步',
  openLead: account => (account ? `用 ${account} 授權` : '開啟授權頁完成授權'),
  openPage: '開啟授權頁',
  openFail: '開不了授權頁，請再按一次；還是不行請告訴我們。',
  meta: (host, fingerprint, left) => `${host} ・ ${SECRET_TEXT.fpLabel} ${fingerprint} ・ ${countdownText(left)}`,
  left: sec => countdownText(sec),
  codeLabel: '貼上授權碼',
  codeHint: '授權頁最後給的那串字',
  codeEmpty: '請先貼上授權碼',
  codeTooLong: '這串字太長了，請確認貼的是授權碼',
  paste: '從剪貼簿貼上',
  pasteFail: '讀不到剪貼簿，請長按輸入框貼上',
  signing: label => `${label} 授權中`,
  signingNote: '授權碼已送出、收不回來；結果出來會提示你',
  ok: '授權好了',
  okNote: '那台的 Claude 可以正常用了',
  healthy: '不需要授權',
  fail: '沒授權成功',
  wrongCode: '授權碼不對，請重新開授權頁',
  partCode: AUTH_AGAIN_TEXT,
  notePartCode: label => `${label} 的授權碼沒有貼完整，請按「${ENTRY_TEXT.newButton}」「${ENTRY_TEXT.anotherButton}」或「${ENTRY_TEXT.rowButton}」回去整串重貼`,
  tooLong: '授權頁幾次都過期了，請按「重來」',
  noteOk: label => `${label} 授權好了`,
  noteHealthy: label => `${label} 目前已經授權，不需要再授權`,
  noteFail: (label, reason) => `${label} 沒授權成功：${reason}`,
  noteWrongCode: label => `${label} 的授權碼不對，請按「${ENTRY_TEXT.newButton}」「${ENTRY_TEXT.anotherButton}」或「${ENTRY_TEXT.rowButton}」再開一次授權頁`,
  pairTitle: label => `第一次授權「${label}」，要先配對`,
  pairNote: '請到那台，用 SSH 或本機終端執行 asn-bridge remote pair，不要在夥伴視窗裡執行。螢幕會出現指紋和配對碼。',
  rePairTitle: '那台需要重新配對',
  rePairNote: '那台記得的金鑰和這邊的不同（可能重裝過）。請到那台執行 asn-bridge remote pair 取新的配對碼。',
  verifyTitle: label => `核對「${label}」的指紋`,
  verifyNote: '下面哪一組和那台螢幕上的指紋一模一樣？',
  verifyNone: KEY_TEXT.none,
  pairCodeTitle: '輸入配對碼',
  pairCodeNote: '就是那台螢幕上的 16 個字，10 分鐘內有效，只能用一次。',
  pairCodeHint: '配對碼',
  cancel: '取消',
  hide: '先關掉',
  back: '上一步',
  next: '下一步',
  done: '完成',
  redo: '重來',
})

/** 最下方固定三顆：取消／上一步／下一步，位置不動，用不到的變灰 */
export function buttonsOf(s) {
  const b = (key, text, on) => ({ key, text, on })
  const T = DRAWER_TEXT
  const [cancel, back, next] = {
    pair: [true, false, true],
    verify: [true, true, false],
    pairCode: [true, true, true],
    prepare: [true, false, false],
    open: [true, false, true],
    code: [true, true, true],
    signing: [true, false, false],
    ok: [false, false, true],
    fail: [true, s.canBack === true, true],
  }[s.step] ?? [true, false, false]
  return [
    b('cancel', s.step === 'signing' ? T.hide : T.cancel, cancel),
    b('back', T.back, back),
    b('next', s.step === 'ok' ? T.done : s.step === 'fail' ? T.redo : T.next, next),
  ]
}

export const progressOf = (step, withPair = false) => (withPair ? { pair: 1, verify: 2, pairCode: 3, prepare: 4, open: 5, code: 6, signing: 7, ok: 7, fail: 7 } : { prepare: 1, open: 2, code: 3, signing: 4, ok: 4, fail: 4 })[step] ?? 1
export const progressTotal = withPair => (withPair ? 7 : 4)

// 後台查清單只給設備名稱（沒取名的是代號），沒有另外給代號：用名稱對是哪一台
const sameDevice = (nodeName, { node, label }) => nodeName === node || (displayDeviceName(nodeName) !== '' && displayDeviceName(nodeName) === displayDeviceName(label))
const isClaudeLink = url => { const host = loginLinkHost(url); return host !== null && LOGIN_HOSTS.some(h => host === h || host.endsWith('.' + h)) }
const carriesShortId = purpose => /（編號 [0-9a-f]{12}）$/.test(purpose)

const matchesOf = (rows, shortId) => (SHORT_ID_RE.test(shortId) ? rows.filter(r => r.program === AUTH_PROGRAM && r.purpose.endsWith(shortIdMark(shortId))) : [])

export const matchCount = (raw, { node, label, used, shortId }) => matchesOf(normalizeList(raw).filter(r => !used.has(r.id) && sameDevice(r.nodeName, { node, label })), shortId).length

export function pickRequest(raw, { node, label, used, shortId = '' }) {
  const rows = normalizeList(raw).filter(r => !used.has(r.id) && sameDevice(r.nodeName, { node, label }))
  if (shortId !== '') {
    const hits = matchesOf(rows, shortId)
    return hits.length === 1 ? hits[0] : null
  }
  return rows.find(r => LOGIN_PROGRAMS.includes(r.program) && !carriesShortId(r.purpose) && isClaudeLink(r.link)) ?? null
}

const ENDED_RE = /expired|already_answered|not_found|已經結束/
const fresh = () => ({ active: false, node: '', label: '', realLabel: '', account: '', route: 'legacy', step: 'prepare', req: null, left: 0, deadline: 0, code: '', error: '', openErr: '', note: '', reason: '', canBack: false, healthy: false, needsPair: false, trusted: false, options: [], challengeId: '', pairCode: '', pairError: '', picking: false })

export function createReloginDrawer({ setupApi, askApi, authApi = null, verifyApi = null, openPage, readClipboard, notify, onAuthorized = () => {}, onClose = () => {}, reactive = x => x, now = () => Date.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const setup = setupApi ?? authApi
  const ask = askApi ?? authApi
  const s = reactive(fresh())
  const used = new Set()
  const abandoned = new Map()
  const refused = new Set()
  const tried = new Set()
  const parked = new Map()
  let gen = 0, running = false, sending = false, polling = false, renewing = false, waitOld = false, renews = 0
  let watch = { since: 0, saw: false, reached: false, fails: 0 }
  let pollTimer = null, tickTimer = null
  let rid = '', shortId = '', readyUrl = '', lastCode = ''
  const device = () => s.route === 'device'
  const PRE_STEPS = ['pair', 'verify', 'pairCode']

  const startTimers = () => {
    if (pollTimer === null) pollTimer = setIntervalFn(() => void poll(), POLL_MS)
    if (tickTimer === null) tickTimer = setIntervalFn(() => void tick(), 1000)
  }
  const stopIfIdle = () => {
    if (running || abandoned.size || parked.size) return
    if (pollTimer !== null) { clearIntervalFn(pollTimer); pollTimer = null }
    if (tickTimer !== null) { clearIntervalFn(tickTimer); tickTimer = null }
  }
  const dropRid = () => {
    if (rid && authApi) void Promise.resolve(authApi.deviceCancel(rid)).catch(e => console.info('[ASN] 丟掉授權請求的私鑰沒成功', String(e?.message ?? e)))
    rid = ''
  }
  const close = () => {
    const wasActive = s.active
    gen++; running = false; sending = false; waitOld = false; dropRid(); shortId = ''; readyUrl = ''; lastCode = ''; Object.assign(s, fresh()); stopIfIdle()
    if (wasActive) try { onClose() } catch (e) { console.info('[ASN] 關抽屜後通知外殼失敗', String(e?.message ?? e)) }
  }
  const stop = () => { abandoned.clear(); parked.clear(); close() }

  const deny = async id => {
    used.add(id)
    try { await ask.secretReply(id, null); return '' } catch (e) {
      const raw = String(e?.message ?? e)
      console.info('[ASN] 回絕登入請求沒成功', raw)
      return raw
    }
  }
  const takenBefore = (id, raw) => tried.has(id) && ENDED_RE.test(raw) && !/not_found/.test(raw)

  function park() {
    if (!running || !s.req || !(s.step === 'signing' || !s.active)) return
    parked.set(s.node, { s: { ...s, active: false }, watch, shortId, readyUrl, lastCode, renews })
  }
  function unpark(p) {
    parked.delete(p.s.node)
    Object.assign(s, p.s, { active: true })
    ;({ watch, shortId, readyUrl, lastCode, renews } = p)
    running = true
    startTimers()
  }
  const authorized = (d, healthy) => {
    try { onAuthorized({ node: d.node, account: d.account, ...(healthy ? { healthy: true } : {}) }) } catch (e) { console.info('[ASN] 授權後通知外殼失敗', String(e?.message ?? e)) }
  }
  const tellOk = (d, healthy) => notify((healthy ? DRAWER_TEXT.noteHealthy : DRAWER_TEXT.noteOk)(d.label), 'ok')

  function fail(reason, canBack) {
    Object.assign(s, { step: 'fail', reason, canBack, code: '', error: '', pairCode: '' })
    if (!canBack) { running = false; s.req = null }
    if (!s.active) notify(DRAWER_TEXT.noteFail(s.label, reason), 'fail')
    stopIfIdle()
  }

  function succeed(text) {
    const healthy = HEALTHY_TEXTS.includes(text)
    Object.assign(s, { step: 'ok', healthy, req: null, code: '', error: '' })
    running = false
    if (!s.active) tellOk(s, healthy)
    authorized(s, healthy)
    stopIfIdle()
  }

  const clearPair = node => {
    if (authApi) void Promise.resolve(authApi.pairClear(node)).catch(e => console.info('[ASN] 清掉已配對的標記沒成功', String(e?.message ?? e)))
  }
  function backToPair(note, trusted) {
    dropRid(); shortId = ''; readyUrl = ''; lastCode = ''
    sending = false
    if (note) clearPair(s.node)
    Object.assign(s, { step: 'pair', req: null, reason: '', canBack: false, code: '', error: '', pairCode: '', pairError: '', note, needsPair: true, trusted })
  }

  async function sendLegacy(g) {
    let res = null
    try { res = await setup.remoteRequest(s.node, true) } catch (e) {
      if (g !== gen) return
      sending = false
      return fail(setupErrorText(e), false)
    }
    if (g !== gen) return
    sending = false
    waitOld = res?.already === true && (renewing || refused.has(s.node))   // 那台還在收舊的那一輪：等它結束再送一次
    if (res?.already !== true) refused.delete(s.node)
    if (!waitOld) s.note = setupLeadOf(res)   // 別處先開的那一輪：明說，接著看它的進度
    watch.since = now()
  }

  async function sendDevice(g, pairCode) {
    let res = null
    try { res = await authApi.deviceRequest(s.node, pairCode ?? null) } catch (e) {
      if (g !== gen) return
      sending = false
      return fail(setupErrorText(e), false)
    }
    if (g !== gen) return
    sending = false
    if (res?.state === 'untrusted') return backToPair('', false)
    if (res?.state === 'need_pair') return backToPair('', true)
    if (res?.state === 'bad_code') { running = true; return Object.assign(s, { step: 'pairCode', pairError: FLOW_TEXT.badCode, pairCode: '' }) }
    if (res?.already === true) return fail(FLOW_TEXT.already, false)
    if (typeof res?.rid !== 'string' || !res.rid) return fail(setupErrorText(''), false)
    rid = res.rid
    watch.since = now()
  }

  async function send(pairCode) {
    const g = gen
    Object.assign(s, { step: 'prepare', reason: '', canBack: false, note: '', pairError: '' })
    watch = { since: now(), saw: false, reached: false, fails: 0 }
    sending = true; waitOld = false
    if (device()) return sendDevice(g, pairCode)
    return sendLegacy(g)
  }

  async function renew() {
    if (renews >= RENEW_MAX) return fail(DRAWER_TEXT.tooLong, false)
    renews++
    if (s.req) used.add(s.req.id)
    Object.assign(s, { req: null, left: 0, deadline: 0, code: '', error: '', note: '' })
    renewing = true
    shortId = ''; readyUrl = ''
    await send(device() ? lastCode : undefined)
  }

  function takeRequest(d, r) {
    const part = isAgainPurpose(r.purpose)
    const wrong = d.step === 'signing'
    Object.assign(d, { req: r, left: r.secondsLeft, deadline: now() + r.secondsLeft * 1000, step: 'open', code: '', error: '', openErr: '', reason: '', canBack: false, note: part ? DRAWER_TEXT.partCode : wrong ? DRAWER_TEXT.wrongCode : '' })
    if ((part || wrong) && !d.active) notify((part ? DRAWER_TEXT.notePartCode : DRAWER_TEXT.noteWrongCode)(d.label), 'fail')
  }
  function onRequest(r) {
    takeRequest(s, r)
    renewing = false; waitOld = false; refused.delete(s.node)
  }
  const withLink = (found, d, url) => (d.route === 'device' ? { ...found, link: url, linkHost: loginLinkHost(url) ?? '' } : found)

  function settleParked(d, view) {
    if (view.ok) {
      const healthy = HEALTHY_TEXTS.includes(view.text)
      tellOk(d, healthy)
      return authorized(d, healthy)
    }
    if (isCancelled(view.text) || (d.step !== 'signing' && TIMED_OUT_TEXTS.includes(view.text))) return
    if (isNeedPair(view.text)) clearPair(d.node)
    notify(DRAWER_TEXT.noteFail(d.label, view.text), 'fail')
  }

  async function pollParked(list) {
    for (const [node, p] of [...parked]) {
      const found = list ? pickRequest(list, { node, label: p.s.realLabel, used, shortId: p.shortId }) : null
      if (found && found.id !== p.s.req.id) { takeRequest(p.s, withLink(found, p.s, p.readyUrl)); continue }
      let res
      try { res = { ok: true, st: setupStateOf((await setup.remoteStatus())?.nodes, node) } } catch { res = { ok: false } }
      if (parked.get(node) !== p) continue
      const { next, view } = setupStep(p.watch, res, now())
      p.watch = next
      if (!view?.done) continue
      parked.delete(node)
      settleParked(p.s, view)
    }
  }

  async function pollAbandoned(list) {
    for (const [node, a] of [...abandoned]) {
      const found = list ? pickRequest(list, { node, label: a.label, used }) : null
      if (found) { abandoned.delete(node); await deny(found.id); continue }
      let res
      try { res = { ok: true, st: setupStateOf((await setup.remoteStatus())?.nodes, node) } } catch { res = { ok: false } }
      const { next, view } = setupStep(a, res, now())
      if (abandoned.get(node) !== a) continue
      Object.assign(a, next)
      if (view?.done) abandoned.delete(node)
    }
  }

  function finishWith(view) {
    if (view.ok) return succeed(view.text)
    if (isNeedPair(view.text)) return backToPair(view.text, true)
    if (isCancelled(view.text)) { running = false; return close() }
    if (TIMED_OUT_TEXTS.includes(view.text) && ['prepare', 'open', 'code'].includes(s.step)) return renew()
    return fail(view.text, false)
  }

  async function fetchDevice(g) {
    let r = null
    try { r = await authApi.deviceFetch(rid) } catch (e) { return console.info('[ASN] 取授權頁這一輪沒成功', String(e?.message ?? e)) }
    if (g !== gen || !running) return
    switch (r?.state) {
      case 'waiting': {
        const st = ['pending', 'taken', 'done', 'failed'].includes(r.status) ? { state: r.status, detail: String(r.detail ?? '').slice(0, 300), replaced: '' } : null
        const { next, view } = setupStep(watch, { ok: true, st }, now())
        watch = next
        return view?.done ? finishWith(view) : undefined
      }
      case 'ready': {
        const raw = typeof r.url === 'string' ? r.url : ''
        const urlState = loginUrlState(raw, 'claude')
        const id = typeof r.code === 'string' ? r.code : ''
        if (urlState === 'incomplete') { rid = ''; return fail(FLOW_TEXT.urlIncomplete, false) }
        const url = urlState === 'ok' ? raw : ''
        if (!url || !SHORT_ID_RE.test(id)) { rid = ''; return fail(FLOW_TEXT.bad, false) }
        rid = ''; lastCode = ''
        shortId = id; readyUrl = url
        return
      }
      case 'untrusted': return backToPair('', false)
      case 'expired': case 'delivered': case 'gone': { rid = ''; return fail(FLOW_TEXT.expired, false) }
      default: { rid = ''; return fail(FLOW_TEXT.bad, false) }
    }
  }

  async function pollFlow(list) {
    const g = gen
    if (device() && !shortId) return sending || !rid ? undefined : fetchDevice(g)
    if (list && device() && matchCount(list, { node: s.node, label: s.realLabel, used, shortId }) > 1) { rid = ''; return fail(FLOW_TEXT.several, false) }
    const found = list ? pickRequest(list, { node: s.node, label: s.realLabel, used, shortId: device() ? shortId : '' }) : null
    if (found) {
      if (s.req?.id !== found.id) return onRequest(withLink(found, s, readyUrl))
      s.deadline = Math.min(s.deadline, now() + found.secondsLeft * 1000)
    }
    if (sending) return
    let res
    try { res = { ok: true, st: setupStateOf((await setup.remoteStatus())?.nodes, s.node) } } catch { res = { ok: false } }
    if (g !== gen || !running || sending) return
    const { next, view } = setupStep(watch, res, now())
    watch = next
    if (!view?.done) return
    if (waitOld) return send()
    return finishWith(view)
  }

  async function poll() {
    if (polling || (!running && !abandoned.size && !parked.size)) return
    const pairing = running && device() && PRE_STEPS.includes(s.step)
    if (pairing && !parked.size) return
    polling = true
    try {
      let list = null
      try { list = await ask.secretPending() } catch { list = null }
      await pollAbandoned(list)
      await pollParked(list)
      if (running && !pairing) await pollFlow(list)
    } finally { polling = false; stopIfIdle() }
  }

  // 倒數照到期時刻算，不是一秒扣一次：App 切到瀏覽器時計時器會停，回來要看到正確的剩餘時間
  async function tick() {
    if (!running || !s.req || !['open', 'code'].includes(s.step)) return
    s.left = Math.max(0, Math.ceil((s.deadline - now()) / 1000))
    if (s.left <= 0) await renew()
  }

  function failParked(p, id, raw) {
    if (ENDED_RE.test(raw)) { used.add(id); parked.delete(p.s.node) }
    Object.assign(p.s, { step: 'fail', reason: errorText(raw) })
    notify(DRAWER_TEXT.noteFail(p.s.label, p.s.reason), 'fail')
    stopIfIdle()
  }

  async function submit() {
    const value = String(s.code ?? '').trim()
    if (!value) { s.error = DRAWER_TEXT.codeEmpty; return }
    if (new TextEncoder().encode(value).length > SECRET_MAX_BYTES) { s.error = DRAWER_TEXT.codeTooLong; return }
    const id = s.req.id
    Object.assign(s, { step: 'signing', code: '', error: '', note: '' })
    try {
      await ask.secretReply(id, value)
      used.add(id)
    } catch (e) {
      const raw = String(e?.message ?? e ?? '').split(value).join('（授權碼略）')
      console.info('[ASN] 授權碼沒送出去', raw)
      const again = takenBefore(id, raw)
      tried.add(id)
      if (again) { used.add(id); return }
      const behind = [...parked.values()].find(p => p.s.req.id === id && p.s.step === 'signing')
      if (behind) return failParked(behind, id, raw)
      if (s.step !== 'signing' || s.req?.id !== id) return
      const gone = ENDED_RE.test(raw)
      if (gone) used.add(id)
      fail(errorText(raw), !gone)
    }
  }

  async function redo() {
    const old = s.req, pending = s.canBack && old ? old.id : ''
    renews = 0; running = true; sending = true
    Object.assign(s, { step: 'prepare', req: null, left: 0, note: '', reason: '', canBack: false })
    renewing = Boolean(pending)
    startTimers()
    const g = gen
    const refusal = pending ? await deny(pending) : ''
    if (g !== gen) return
    if (takenBefore(pending, refusal)) {
      renewing = false; sending = false
      return Object.assign(s, { step: 'signing', req: old })
    }
    if (device()) return beginDevice(g)
    await send()
  }

  async function beginDevice(g = gen) {
    let st = null
    try { st = await authApi.nodeState(s.node) } catch (e) {
      if (g !== gen) return
      return fail(setupErrorText(e), false)
    }
    if (g !== gen) return
    const trusted = st?.trusted === true
    if (trusted && st?.paired === true) { s.needsPair = false; s.trusted = true; return send() }
    sending = false
    Object.assign(s, { needsPair: true, trusted, step: 'pair', note: '' })
  }

  async function open(node, label, account = '', { route = 'legacy', realLabel = '' } = {}) {
    if (running && s.node === node && s.step !== 'fail') { s.active = true; return }
    abandoned.delete(node)
    park()
    close()
    const back = parked.get(node)
    if (back && back.s.step !== 'fail') return unpark(back)
    parked.delete(node)
    const asDevice = route === 'device' && authApi !== null
    Object.assign(s, { active: true, node: String(node ?? ''), label: String(label ?? ''), realLabel: String(realLabel || (label ?? '')), account: String(account ?? ''), route: asDevice ? 'device' : 'legacy' })
    running = true; renewing = false; renews = 0
    startTimers()
    if (asDevice) return beginDevice()
    await send()
  }

  async function loadChallenge(g) {
    let ch = null
    try { ch = await verifyApi.challenge({ node: s.node }) } catch (e) {
      if (g !== gen) return
      return fail(setupErrorText(e), false)
    }
    if (g !== gen) return
    if (ch?.state === 'blocked') return fail(KEY_TEXT.blocked, false)
    if (ch?.state === 'locked') return fail(KEY_TEXT.locked, false)
    if (ch?.state !== 'ok') return fail(KEY_TEXT.noKey, false)
    Object.assign(s, { step: 'verify', options: ch.options, challengeId: ch.id, error: '' })
  }

  async function advancePair() {
    const g = gen
    if (s.trusted) return Object.assign(s, { step: 'pairCode', pairError: '', pairCode: '' })
    s.picking = true
    let r = null
    try { r = await authApi.nodeKey(s.node, s.realLabel) } catch (e) {
      if (g !== gen) return
      s.picking = false
      return fail(setupErrorText(e), false)
    }
    if (g !== gen) return
    s.picking = false
    switch (r?.state) {
      case 'trusted': s.trusted = true; return Object.assign(s, { step: 'pairCode', pairError: '', pairCode: '' })
      case 'candidate': return loadChallenge(g)
      case 'changed': return fail(KEY_TEXT.changed, false)
      case 'unsupported': return fail(KEY_TEXT.unsupported, false)
      case 'not_found': return fail(KEY_TEXT.notFound, false)
      default: return fail(KEY_TEXT.noKey, false)
    }
  }

  async function choose(index) {
    if (!s.active || s.step !== 'verify' || s.picking) return
    const g = gen
    s.picking = true
    let out = ''
    try { out = await verifyApi.pick(s.challengeId, index, s.node) } catch (e) {
      if (g !== gen) return
      s.picking = false
      return fail(setupErrorText(e), false)
    }
    if (g !== gen) return
    s.picking = false
    if (out === 'done') { s.trusted = true; return Object.assign(s, { step: 'pairCode', pairError: '', pairCode: '', options: [] }) }
    if (out === 'none') return fail(KEY_TEXT.noneMatch, false)
    if (out === 'blocked') return fail(KEY_TEXT.blocked, false)
    if (out === 'locked') return fail(KEY_TEXT.locked, false)
    if (out === 'wrong') return fail(KEY_TEXT.wrong, false)
    if (out === 'expired') return loadChallenge(g)
    if (out === 'cancel') return
    return fail(KEY_TEXT.failed, false)
  }

  async function submitPair() {
    const value = String(s.pairCode ?? '').trim()
    if (!value) { s.pairError = FLOW_TEXT.badCode; return }
    lastCode = value
    s.pairCode = ''
    renews = 0
    await send(value)
  }

  async function press(key) {
    if (!s.active || !buttonsOf(s).find(b => b.key === key)?.on) return
    if (key === 'cancel') {
      if (s.step === 'signing') { s.active = false; return }
      if (s.step === 'prepare') {
        if (device()) return close()
        abandoned.set(s.node, { label: s.realLabel, ...watch }); return close()
      }
      const id = s.req?.id
      if (id) refused.add(s.node)
      close()
      if (id) await deny(id)
      return
    }
    if (key === 'back') {
      if (s.step === 'verify' || s.step === 'pairCode') { Object.assign(s, { step: 'pair', error: '', pairError: '', options: [], pairCode: '' }); return }
      s.step = s.step === 'code' ? 'open' : 'code'; s.error = ''; s.reason = ''; s.canBack = false; return
    }
    if (s.step === 'pair') return advancePair()
    if (s.step === 'pairCode') return submitPair()
    if (s.step === 'open') { s.step = 'code'; return }
    if (s.step === 'code') return submit()
    if (s.step === 'ok') return close()
    if (s.step === 'fail') return redo()
  }

  /** 系統返回鍵：結果畫面等於關掉，其他步驟等於按左下那一顆（第 4 步＝先關掉，其餘＝取消） */
  async function dismiss() {
    if (!s.active) return
    if (s.step === 'ok') return close()
    await press('cancel')
  }

  const openLink = async () => { if (s.req?.link) s.openErr = await openPage(s.req.link) }
  async function paste() {
    let text = ''
    try { text = String((await readClipboard()) ?? '').trim() } catch (e) { console.info('[ASN] 讀剪貼簿失敗', String(e?.message ?? e)) }
    if (!text) { s.error = DRAWER_TEXT.pasteFail; return }
    s.code = text; s.error = ''
  }

  const sought = () => ({ node: s.node, label: s.realLabel })
  const claimsDevice = r => r?.program === AUTH_PROGRAM && running && device() && sameDevice(r.nodeName, sought()) && (shortId === '' || String(r.purpose ?? '').endsWith(shortIdMark(shortId)))
  const claimsParked = r => [...parked].some(([node, p]) => sameDevice(r?.nodeName ?? '', { node, label: p.s.realLabel })
    && (p.s.route === 'device' ? r?.program === AUTH_PROGRAM && String(r.purpose ?? '').endsWith(shortIdMark(p.shortId)) : LOGIN_PROGRAMS.includes(r?.program)))
  const claims = r => claimsDevice(r) || (LOGIN_PROGRAMS.includes(r?.program) && !device() && ((running && sameDevice(r.nodeName, sought())) || [...abandoned].some(([node, a]) => sameDevice(r.nodeName, { node, label: a.label })))) || claimsParked(r)

  return { state: s, open, press, dismiss, openLink, paste, choose, claims, poll, tick, stop }
}
