// 手機「重新登入」專屬抽屜（#2557）：狀態與流程。畫面在 parts/relogin-drawer.mjs。node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri（後台指令由呼叫端傳進來）。
// 電腦端沒有改：送的還是同一個重新登入要求（setup_remote_request，mode 'relogin'），登入網址還是隨「要密碼」請求送來（secret_remote），
// 這裡只是把那兩條線接成一個四步的抽屜。授權碼只留在輸入欄與送出的參數，不存、不印。
import { LOGIN_HOSTS, countdownText, errorText, loginLinkHost, normalizeList, SECRET_MAX_BYTES, TEXT as SECRET_TEXT } from '../notice/secret-ask.mjs'
import { setupErrorText, setupLeadOf, setupStateOf, setupStep } from '../mobile/mobile-setup.mjs'
import { displayDeviceName } from '../device/device-known.mjs'

/** 電腦端送登入網址時填的程式名稱（agent_setup/phone.rs 的 PROGRAM；有測試比對） */
export const LOGIN_PROGRAM = 'Claude Code 登入'
/** 電腦端回報「逾時」與「目前登入正常」的句子（agent_setup/setup.rs；有測試比對） */
export const TIMED_OUT_TEXT = '等太久了，登入逾時'
export const HEALTHY_TEXT = '這台電腦的 Claude 目前登入正常，不需要重新登入'
/** 電腦端「授權碼不完整、再要一次」時請求上的用途（agent_setup/phone.rs 的 PURPOSE_AGAIN；有測試比對，#2954） */
export const AGAIN_PURPOSE = '授權碼沒有貼完整：請回登入頁把授權碼整串重新複製（中間的 # 也要），再貼一次'
export const POLL_MS = 3000
/** 登入頁過期後最多自動重拿幾次 */
export const RENEW_MAX = 3

export const DRAWER_TEXT = Object.freeze({
  title: label => `${label} 重新登入 Claude`,
  prepare: label => `等 ${label} 準備登入頁`,
  prepareNote: '約 1 分鐘，好了自動下一步',
  openLead: account => (account ? `用 ${account} 登入` : '開啟登入頁完成授權'),
  openPage: SECRET_TEXT.openLink,
  openFail: SECRET_TEXT.openFail,
  meta: (host, fingerprint, left) => `${host} ・ ${SECRET_TEXT.fpLabel} ${fingerprint} ・ ${countdownText(left)}`,
  left: sec => countdownText(sec),
  codeLabel: '貼上授權碼',
  codeHint: '登入頁最後給的那串字',
  codeEmpty: '請先貼上授權碼',
  codeTooLong: '這串字太長了，請確認貼的是授權碼',
  paste: '從剪貼簿貼上',
  pasteFail: '讀不到剪貼簿，請長按輸入框貼上',
  signing: label => `${label} 登入中`,
  signingNote: '授權碼已送出、收不回來；結果出來會提示你',
  ok: '登入好了',
  okNote: '那台的 Claude 可以正常用了',
  healthy: '不需要重新登入',
  fail: '沒登入成功',
  wrongCode: '授權碼不對，請重新開登入頁',
  partCode: AGAIN_PURPOSE,
  notePartCode: label => `${label} 的授權碼沒有貼完整，請按「重新登入」回去整串重貼`,
  tooLong: '登入頁幾次都過期了，請按「重來」',
  noteOk: label => `${label} 登入好了`,
  noteHealthy: label => `${label} 目前登入正常，不需要重新登入`,
  noteFail: (label, reason) => `${label} 沒登入成功：${reason}`,
  noteWrongCode: label => `${label} 的授權碼不對，請按「重新登入」再開一次登入頁`,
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

/** 進度四格：亮幾格 */
export const progressOf = step => ({ prepare: 1, open: 2, code: 3, signing: 4, ok: 4, fail: 4 })[step] ?? 1

// 後台查清單只給設備名稱（沒取名的是代號），沒有另外給代號：用名稱對是哪一台
const sameDevice = (nodeName, { node, label }) => nodeName === node || (displayDeviceName(nodeName) !== '' && displayDeviceName(nodeName) === displayDeviceName(label))
const isClaudeLink = url => { const host = loginLinkHost(url); return host !== null && LOGIN_HOSTS.some(h => host === h || host.endsWith('.' + h)) }

/** 清單裡屬於這一台、這次還沒處理過的 Claude 登入請求；沒有是 null */
export function pickRequest(raw, { node, label, used }) {
  return normalizeList(raw).find(r => r.program === LOGIN_PROGRAM && !used.has(r.id) && isClaudeLink(r.link) && sameDevice(r.nodeName, { node, label })) ?? null
}

const fresh = () => ({ active: false, node: '', label: '', account: '', step: 'prepare', req: null, left: 0, deadline: 0, code: '', error: '', openErr: '', note: '', reason: '', canBack: false, healthy: false })

/**
 * setupApi：{ remoteRequest(node, true), remoteStatus() }；askApi：{ secretPending(), secretReply(id, code|null) }。
 * openPage(url) 回空字串＝開了、否則回要給人看的話；notify(text, 'ok'|'fail') 是抽屜關著時的結果提示；onDone(node) 登入好了重讀列表。
 */
export function createReloginDrawer({ setupApi, askApi, openPage, readClipboard, notify, onDone = () => {}, reactive = x => x, now = () => Date.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const s = reactive(fresh())
  const used = new Set()          // 送過、回絕過、過期的請求：不再認
  const abandoned = new Map()     // 第 1 步就按取消的那台：晚到的請求要回絕
  const refused = new Set()       // 剛按取消回絕了請求的那台：那一輪還在收尾，馬上重開時它的結果不算這次的
  let gen = 0, running = false, sending = false, polling = false, renewing = false, waitOld = false, renews = 0
  let watch = { since: 0, saw: false, reached: false, fails: 0 }
  let pollTimer = null, tickTimer = null

  const startTimers = () => {
    if (pollTimer === null) pollTimer = setIntervalFn(() => void poll(), POLL_MS)
    if (tickTimer === null) tickTimer = setIntervalFn(() => void tick(), 1000)
  }
  const stopIfIdle = () => {
    if (running || abandoned.size) return
    if (pollTimer !== null) { clearIntervalFn(pollTimer); pollTimer = null }
    if (tickTimer !== null) { clearIntervalFn(tickTimer); tickTimer = null }
  }
  const close = () => { gen++; running = false; sending = false; waitOld = false; Object.assign(s, fresh()); stopIfIdle() }
  const stop = () => { abandoned.clear(); close() }

  const deny = async id => {
    used.add(id)
    try { await askApi.secretReply(id, null) } catch (e) { console.info('[ASN] 回絕登入請求沒成功', String(e?.message ?? e)) }
  }

  function fail(reason, canBack) {
    Object.assign(s, { step: 'fail', reason, canBack, code: '', error: '' })
    if (!canBack) { running = false; s.req = null }
    if (!s.active) notify(DRAWER_TEXT.noteFail(s.label, reason), 'fail')
    stopIfIdle()
  }

  function succeed(text) {
    const healthy = text === HEALTHY_TEXT
    Object.assign(s, { step: 'ok', healthy, req: null, code: '', error: '' })
    running = false
    if (!s.active) notify((healthy ? DRAWER_TEXT.noteHealthy : DRAWER_TEXT.noteOk)(s.label), 'ok')
    try { onDone(s.node) } catch (e) { console.info('[ASN] 重新登入後重讀列表失敗', String(e?.message ?? e)) }
    stopIfIdle()
  }

  async function send() {
    const g = gen
    Object.assign(s, { step: 'prepare', reason: '', canBack: false, note: '' })
    watch = { since: now(), saw: false, reached: false, fails: 0 }
    sending = true; waitOld = false
    let res = null
    try { res = await setupApi.remoteRequest(s.node, true) } catch (e) {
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

  async function renew() {
    if (renews >= RENEW_MAX) return fail(DRAWER_TEXT.tooLong, false)
    renews++
    if (s.req) used.add(s.req.id)
    Object.assign(s, { req: null, left: 0, deadline: 0, code: '', error: '', note: '' })
    renewing = true
    await send()
  }

  function onRequest(r) {
    const part = r.purpose === AGAIN_PURPOSE   // 電腦說授權碼不完整，同一個登入頁再要一次（#2954）
    const wrong = s.step === 'signing'   // 授權碼送出後又來一張：電腦認定碼不對、重開了一輪
    Object.assign(s, { req: r, left: r.secondsLeft, deadline: now() + r.secondsLeft * 1000, step: 'open', code: '', error: '', openErr: '', reason: '', canBack: false, note: part ? DRAWER_TEXT.partCode : wrong ? DRAWER_TEXT.wrongCode : '' })
    renewing = false; waitOld = false; refused.delete(s.node)
    if ((part || wrong) && !s.active) notify((part ? DRAWER_TEXT.notePartCode : DRAWER_TEXT.noteWrongCode)(s.label), 'fail')
  }

  async function pollAbandoned(list) {
    for (const [node, a] of [...abandoned]) {
      const found = list ? pickRequest(list, { node, label: a.label, used }) : null
      if (found) { abandoned.delete(node); await deny(found.id); continue }
      let res
      try { res = { ok: true, st: setupStateOf((await setupApi.remoteStatus())?.nodes, node) } } catch { res = { ok: false } }
      const { next, view } = setupStep(a, res, now())
      if (abandoned.get(node) !== a) continue
      Object.assign(a, next)
      if (view?.done) abandoned.delete(node)
    }
  }

  async function pollFlow(list) {
    const g = gen
    const found = list ? pickRequest(list, { node: s.node, label: s.label, used }) : null
    if (found) {
      if (s.req?.id !== found.id) return onRequest(found)
      s.deadline = Math.min(s.deadline, now() + found.secondsLeft * 1000)
    }
    if (sending) return
    let res
    try { res = { ok: true, st: setupStateOf((await setupApi.remoteStatus())?.nodes, s.node) } } catch { res = { ok: false } }
    if (g !== gen || !running || sending) return
    const { next, view } = setupStep(watch, res, now())
    watch = next
    if (!view?.done) return
    if (waitOld) return send()
    if (view.ok) return succeed(view.text)
    if (view.text === TIMED_OUT_TEXT && ['prepare', 'open', 'code'].includes(s.step)) return renew()
    return fail(view.text, false)
  }

  async function poll() {
    if (polling || (!running && !abandoned.size)) return
    polling = true
    try {
      let list = null
      try { list = await askApi.secretPending() } catch { /* 出口已留警告記錄，下一輪再查 */ }
      await pollAbandoned(list)
      if (running) await pollFlow(list)
    } finally { polling = false; stopIfIdle() }
  }

  // 倒數照到期時刻算，不是一秒扣一次：App 切到瀏覽器時計時器會停，回來要看到正確的剩餘時間
  async function tick() {
    if (!running || !s.req || !['open', 'code'].includes(s.step)) return
    s.left = Math.max(0, Math.ceil((s.deadline - now()) / 1000))
    if (s.left <= 0) await renew()
  }

  async function submit() {
    const value = String(s.code ?? '').trim()
    if (!value) { s.error = DRAWER_TEXT.codeEmpty; return }
    if (new TextEncoder().encode(value).length > SECRET_MAX_BYTES) { s.error = DRAWER_TEXT.codeTooLong; return }
    const g = gen, id = s.req.id
    Object.assign(s, { step: 'signing', code: '', error: '', note: '' })
    try {
      await askApi.secretReply(id, value)
      used.add(id)
    } catch (e) {
      const raw = String(e?.message ?? e ?? '').split(value).join('（授權碼略）')
      console.info('[ASN] 授權碼沒送出去', raw)
      if (g !== gen || s.step !== 'signing' || s.req?.id !== id) return
      const gone = /expired|already_answered|not_found|已經結束/.test(raw)
      if (gone) used.add(id)
      fail(errorText(raw), !gone)
    }
  }

  async function redo() {
    const pending = s.canBack && s.req ? s.req.id : ''
    renews = 0; running = true; sending = true
    Object.assign(s, { step: 'prepare', req: null, left: 0, note: '', reason: '', canBack: false })
    renewing = Boolean(pending)
    startTimers()
    const g = gen
    if (pending) await deny(pending)
    if (g === gen) await send()
  }

  async function open(node, label, account = '') {
    if (running && s.node === node && s.step !== 'fail') { s.active = true; return }
    abandoned.delete(node)
    close()
    Object.assign(s, { active: true, node: String(node ?? ''), label: String(label ?? ''), account: String(account ?? '') })
    running = true; renewing = false; renews = 0
    startTimers()
    await send()
  }

  async function press(key) {
    if (!s.active || !buttonsOf(s).find(b => b.key === key)?.on) return
    if (key === 'cancel') {
      if (s.step === 'signing') { s.active = false; return }
      if (s.step === 'prepare') { abandoned.set(s.node, { label: s.label, ...watch }); return close() }
      const id = s.req?.id
      if (id) refused.add(s.node)
      close()
      if (id) await deny(id)
      return
    }
    if (key === 'back') { s.step = s.step === 'code' ? 'open' : 'code'; s.error = ''; s.reason = ''; s.canBack = false; return }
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

  /** 這筆「要密碼」請求歸抽屜管：一般的密碼框不要再跳出來問一次 */
  const claims = r => r?.program === LOGIN_PROGRAM && ((running && sameDevice(r.nodeName, s)) || [...abandoned].some(([node, a]) => sameDevice(r.nodeName, { node, label: a.label })))

  return { state: s, open, press, dismiss, openLink, paste, claims, poll, tick, stop }
}
