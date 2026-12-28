// 回答夥伴詢問的狀態（#853、asn#2439）：手機頁用這一份，之後電腦的框也用這一份。
// 電腦上的夥伴在問，全文和選項接在那位對話的最下面，按一個就送那個數字；
// 沒在看那位時畫面上方出一條入口（pqBar），點了進那則對話；不跳抽屜、不蓋住正在做的事。
// 全文只給本人看（不寫儲存、不進紀錄、不放系統通知）；沒登入或後台還沒部署就靜默略過；門鈴沒有內容。
// 畫面在 parts/ask-box.mjs，要畫什麼在 ask-box.mjs，請求內容與保護規則在 perm-ask.mjs。
import { isHeldOptions } from './held.mjs'
import {
  ARM_MS as PQ_ARM_MS, POLL_MS as PQ_POLL_MS, RESULT_EVERY_MS as PQ_RESULT_MS,
  RESULT_TRIES as PQ_RESULT_TRIES, TEXT as PERMREQ_TEXT,
  WATCH_MS as PQ_WATCH_MS, decideArgs as pqDecideArgs, errorText as pqError, normalizeList as pqList,
  resultOf as pqResult, stillPending as pqStill, watchOutcome as pqWatchOutcome, expiredUnhandled as pqExpired,
  AUTOCLOSE_MS as PQ_AUTOCLOSE_MS, optionsView as pqOptionsView, riskView as pqRiskView,
  truncNote as pqTruncNote
} from './perm-ask.mjs'
import { QUIET_MS as PQ_QUIET_MS, askFor as pqAskFor, barFor as pqBarFor, recordText as pqRecord, waitsYou } from './ask-box.mjs'
import { LOGIN_CODE_TEXT, pasteErrorText, loginResultOf, replyArgs } from './login-code-ask.mjs'
import { createHold } from './hold-press.mjs'
import { vibratePhone } from '../mobile/mobile.mjs'

export function createAskSession({ api, chat: pqChat, friends, deviceName: pqDeviceName, signedIn, screen, blocked = () => false, say, openPage = async () => LOGIN_CODE_TEXT.openFail }) {
  const { reactive, ref, computed, watch } = globalThis.Vue
  const pq = reactive({ cur: null, armed: false, busy: false, error: '', waiting: false, result: null, friendId: '', choice: 0 })
  const pqDismissed = new Set()
  const pqQuietId = ref('')
  let pqArmTimer = 0, pqResultTimer = 0, pqWatchTimer = 0, pqAutoTimer = 0, pqQuietTimer = 0, pqBarTimer = 0
  const pqWatchStop = () => { clearInterval(pqWatchTimer); pqWatchTimer = 0 }
  const pqClose = () => { pqWatchStop(); clearTimeout(pqAutoTimer); clearTimeout(pqArmTimer); clearInterval(pqResultTimer); Object.assign(pq, { cur: null, armed: false, busy: false, error: '', waiting: false, result: null, friendId: '', choice: 0 }) }
  const permHeld = computed(() => isHeldOptions(pq.cur?.options))   // 外來訊息確認框：請求不帶種類，靠兩顆按鈕的字認
  const pqWaiting = ref([])   // 後台目前在等回答、本人還沒按的請求
  // 過期的在本機也拿掉：查不到清單時（登入掉了、沒網路）不能一直掛著說它還在等
  const pqNote = list => { pqWaiting.value = list.filter(r => !pqDismissed.has(r.id) && r.until > Date.now()) }
  // 正在送出／等結果的那一筆不列（按完馬上退出去，上面不該又說它在等）
  const pqBar = computed(() => pqBarFor(pqWaiting.value.filter(r => !(pq.busy && r.id === pq.cur?.id)), friends(), pqChat()?.id ?? ''))
  // 查一次清單：正在看的那位有請求就接在那則對話裡，其他的由 pqBar 出一條
  async function checkPermReqs() {
    if (!signedIn() || !screen.visible()) return
    let list
    try { list = pqList(await api.permReqList(), pqDeviceName) } catch { return /* 出口已留警告記錄，下一輪再查 */ }
    pqNote(list)
    const here = pqChat(), mine = here ? pqAskFor(list, here) : null
    // 正在送出／等結果時不換；密碼框蓋著畫面時先不放（解除延遲啟用的時間要在看得到的時候算）
    if (!mine || mine.id === pq.cur?.id || pq.busy || pq.waiting || blocked()) return
    pqClose()
    Object.assign(pq, { cur: mine, friendId: here.id })
    pqArmTimer = setTimeout(() => { pq.armed = true }, PQ_ARM_MS)
    pqWatchStart()
  }
  // 上面那一條在的時候每 5 秒查一次（電腦撤回不會通知手機）：處理掉或過期了，那條要跟著消失。框自己有在查就不重複查
  watch(() => !!pqBar.value, on => {
    clearInterval(pqBarTimer)
    if (on) pqBarTimer = setInterval(() => { pqNote(pqWaiting.value); if (!pq.cur || pq.result) void checkPermReqs() }, PQ_WATCH_MS)
  })
  // 框開著時每 5 秒看一次這筆還在不在：電腦撤回不會通知手機，不查的話按鈕會一直留著（#921）。
  // 只在框開著而且畫面在前景時查；關框或切到背景就停；查不到（失敗）不當成結束
  async function pqWatchTick() {
    const cur = pq.cur
    if (!cur || pq.busy || pq.waiting || pq.result || !screen.visible()) return
    let raw
    try { raw = await api.permReqList() } catch { return }
    pqNote(pqList(raw, pqDeviceName))
    const out = pqWatchOutcome(pqStill(raw, cur.id), pqExpired(raw, cur))
    if (out && pq.cur === cur && !pq.busy && !pq.waiting && !pq.result) { pqWatchStop(); pq.result = out; pqAutoArm() }
  }
  function pqAutoArm() {
    clearTimeout(pqAutoTimer); pqAutoTimer = 0
    const cur = pq.cur
    if (!cur || !pq.result?.auto || !screen.visible()) return
    pqAutoTimer = setTimeout(() => { pqAutoTimer = 0; if (pq.cur === cur && pq.result?.auto) pqBoxEnd(pq.result.ok) }, PQ_AUTOCLOSE_MS)
  }
  function pqBoxEnd(quiet) {
    if (quiet) {
      clearTimeout(pqQuietTimer)
      pqQuietId.value = pq.friendId
      pqQuietTimer = setTimeout(() => { pqQuietId.value = '' }, PQ_QUIET_MS)
    } else if (pqQuietId.value === pq.friendId) pqQuietId.value = ''
    pqClose()
    void checkPermReqs()
  }
  function pqWatchStart() {
    pqWatchStop()
    if (pq.cur && !pq.result && screen.visible()) pqWatchTimer = setInterval(() => { void pqWatchTick() }, PQ_WATCH_MS)
  }
  function pqWaitResult(id) {
    let tries = 0
    pq.waiting = true
    clearInterval(pqResultTimer)
    pqResultTimer = setInterval(async () => {
      tries += 1
      let r = null
      try { const raw = await api.permReqList(); r = pq.cur?.login ? loginResultOf(raw, id) : pqResult(raw, id) } catch {}
      if (!r && tries < PQ_RESULT_TRIES) return
      clearInterval(pqResultTimer)
      Object.assign(pq, { waiting: false, result: r ?? { ok: false, text: PERMREQ_TEXT.unknown } })
    }, PQ_RESULT_MS)
  }
  async function decidePermReq(n) {
    const cur = pq.cur
    if (!cur || pq.busy || !pq.armed) return
    const args = pqDecideArgs(cur, n)
    if (!args) return
    pq.busy = true; pq.error = ''; pq.choice = n
    try { await api.permReqDecide(args); pqDismissed.add(cur.id); pqNote(pqWaiting.value); pqWaitResult(cur.id) }
    catch (e) { pq.error = pqError(e); pq.busy = false }
  }
  async function sendLoginCode(code) {
    const cur = pq.cur
    if (!cur?.login || pq.busy || !pq.armed) return
    const args = replyArgs(cur, code)
    if (!args) { pq.error = LOGIN_CODE_TEXT.formatBad; return }
    pq.busy = true; pq.error = ''
    try { await api.permReqReply(args); pqDismissed.add(cur.id); pqNote(pqWaiting.value); pqWaitResult(cur.id) }
    catch (e) { pq.error = pasteErrorText(e); pq.busy = false }
  }
  async function openLogin() {
    const url = pq.cur?.login?.url
    if (!url || pq.busy) return
    pq.error = await openPage(url, LOGIN_CODE_TEXT.openFail)
  }
  const permOpts = computed(() => pqOptionsView(pq.cur))
  const permRisk = computed(() => pqRiskView(pq.cur))
  const permTrunc = computed(() => pqTruncNote(pq.cur))
  const permHold = createHold({ onDone: n => { void decidePermReq(n) }, vibrate: ms => { if (navigator.userActivation?.hasBeenActive !== false) vibratePhone(null, ms) }, state: reactive({ key: null }) })
  watch(() => [pq.cur?.id, pq.busy, pq.waiting], () => permHold.cancel())
  screen.onBlur(() => permHold.cancel())
  screen.onVisibility(() => { if (!screen.visible()) permHold.cancel() })
  const permPress = o => { if (!o.hold) void decidePermReq(o.n) }
  function permHoldStart(o) { if (o.hold && !pq.busy && pq.armed) permHold.start(o.n) }
  function permHoldKey(o, e) { if (o.hold && !pq.busy && pq.armed && permHold.keyDown(o.n, e)) e.preventDefault() }
  watch(() => pq.result, r => {
    if (!r || (r.auto && r.ok)) return
    if (!r.noted) say({ text: pqRecord(pq.cur, pq.choice, r), friendId: pq.friendId, record: true })
    if (!r.auto) pqBoxEnd(r.ok === true)
  })
  watch(() => pqChat()?.id ?? '', id => {
    if (pq.friendId && pq.friendId !== id && !pq.busy && !pq.waiting) pqClose()
    if (id) void checkPermReqs()
  })
  watch(() => waitsYou(pqChat()), on => { if (on) void checkPermReqs() })
  const permView = computed(() => ({ opts: permOpts.value, risk: permRisk.value, trunc: permTrunc.value, held: permHeld.value }))
  const permOn = { sendCode: sendLoginCode, openLogin, press: permPress, holdStart: permHoldStart, holdEnd: () => permHold.cancel(), holdKey: permHoldKey, holdKeyUp: e => permHold.keyUp(e) }
  screen.onVisibility(() => { if (screen.visible()) { pqWatchStart(); pqAutoArm() } else { pqWatchStop(); clearTimeout(pqAutoTimer); pqAutoTimer = 0 } void checkPermReqs() })
  setInterval(() => { void checkPermReqs() }, PQ_POLL_MS)
  return { pq, pqBar, pqQuietId, pqWaiting, permView, permOn, permHold, decidePermReq, checkPermReqs }
}
