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
  resultOf as pqResult, stillPending as pqStill, watchOutcome as pqWatchOutcome,
  AUTOCLOSE_MS as PQ_AUTOCLOSE_MS, optionsView as pqOptionsView, riskView as pqRiskView,
  truncNote as pqTruncNote
} from './perm-ask.mjs'
import { QUIET_MS as PQ_QUIET_MS, askFor as pqAskFor, barFor as pqBarFor, recordText as pqRecord, waitsYou } from './ask-box.mjs'
import { LOGIN_CODE_TEXT, pasteErrorText, loginResultOf, replyArgs } from './login-code-ask.mjs'
import { createHold } from './hold-press.mjs'
import { vibratePhone } from '../mobile/mobile.mjs'

/**
 * 建立一頁的詢問狀態。呼叫端在 setup 裡建一次。
 *  api：{ permReqList(), permReqDecide({ id, choiceN, hash }) }
 *  chat：正在看的那一則一對一對話（沒有回 null）；friends：名單；deviceName：節點 → 電腦名
 *  signedIn：本人登入著沒有；screen：畫面看不看得到、失去焦點（shells/page-screen.mjs）
 *  blocked：有別的東西蓋著畫面時先不放框；say：在對話尾端留一行
 */
export function createAskSession({ api, chat: pqChat, friends, deviceName: pqDeviceName, signedIn, screen, blocked = () => false, say, openPage = async () => LOGIN_CODE_TEXT.openFail }) {
  const { reactive, ref, computed, watch } = globalThis.Vue
  // friendId：這一筆接在哪位夥伴的對話最下面。choice：本人按了第幾項
  const pq = reactive({ cur: null, armed: false, busy: false, error: '', waiting: false, result: null, friendId: '', choice: 0 })
  const pqDismissed = new Set()   // 本人按過的：清單還沒更新的那段時間不再列
  const pqQuietId = ref('')   // 剛在哪位的框按過：名單上的畫面字還沒更新的那段時間，不另外冒出沒有按鈕的框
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
    try { raw = await api.permReqList() } catch { return /* 出口已留警告記錄，下一輪再查 */ }
    pqNote(pqList(raw, pqDeviceName))
    const out = pqWatchOutcome(pqStill(raw, cur.id))
    if (out && pq.cur === cur && !pq.busy && !pq.waiting && !pq.result) { pqWatchStop(); pq.result = out; pqAutoArm() }
  }
  // 電腦那邊已經處理掉、本人沒按過：顯示一行字，約 2 秒後自己收框（只有輪詢這條會走到；按了選項之後的 cancelled 不自動收）。
  // 計時器到了要確認還是同一筆；切到背景會清掉，回前景再重排
  function pqAutoArm() {
    clearTimeout(pqAutoTimer); pqAutoTimer = 0
    const cur = pq.cur
    if (!cur || !pq.result?.auto || !screen.visible()) return
    pqAutoTimer = setTimeout(() => { pqAutoTimer = 0; if (pq.cur === cur && pq.result?.auto) pqBoxEnd(true) }, PQ_AUTOCLOSE_MS)
  }
  // 對話裡的框收掉、再看有沒有下一筆（畫面換了就換新框）。quiet＝送成功或電腦自己處理掉了：名單上的畫面字還沒更新，先安靜一下。
  // 沒送成的不安靜：畫面多半還停在那裡，要馬上有「開啟終端選擇」可按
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
      try { const raw = await api.permReqList(); r = pq.cur?.login ? loginResultOf(raw, id) : pqResult(raw, id) } catch { /* 出口已留警告記錄，下一輪再查 */ }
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
  // #1445：照原本的選項顯示、危險提示（只從電腦端的代碼查表，不從本文推斷）、要小心的放行類按住一秒才算
  const permOpts = computed(() => pqOptionsView(pq.cur))
  const permRisk = computed(() => pqRiskView(pq.cur))
  const permTrunc = computed(() => pqTruncNote(pq.cur))
  const permHold = createHold({ onDone: n => { void decidePermReq(n) }, vibrate: ms => { if (navigator.userActivation?.hasBeenActive !== false) vibratePhone(null, ms) }, state: reactive({ key: null }) })   // 沒真的點過畫面時瀏覽器不准震，也不要叫
  watch(() => [pq.cur?.id, pq.busy, pq.waiting], () => permHold.cancel())
  // 按住到一半 App 被切走、失去焦點：取消（不能在背景按滿送出；審查要求）
  screen.onBlur(() => permHold.cancel())
  screen.onVisibility(() => { if (!screen.visible()) permHold.cancel() })
  const permPress = o => { if (!o.hold) void decidePermReq(o.n) }   // 點一下只算不用按住的；要按住的放開時的 click 不算
  function permHoldStart(o) { if (o.hold && !pq.busy && pq.armed) permHold.start(o.n) }
  function permHoldKey(o, e) { if (o.hold && !pq.busy && pq.armed && permHold.keyDown(o.n, e)) e.preventDefault() }
  // 框裡那筆有結果了：在那位的對話留一行、收框。本人沒按過、電腦自己處理掉的（auto）由 pqAutoArm 收，不留記錄
  watch(() => pq.result, r => {
    if (!r || r.auto) return
    // 走對話窗格那一條的固定函式：不給識別鍵＝不上底部條、只在那位的對話尾端留一行
    // 電腦端已經請後台記了（#3163，各裝置都看得到）：這裡不另寫
    if (!r.noted) say({ text: pqRecord(pq.cur, pq.choice, r), friendId: pq.friendId, record: true })
    pqBoxEnd(r.ok === true)
  })
  // 換到別則或離開對話：框收掉（送出中、等結果的留著，結果照樣記回那位的對話）；進到一則一對一對話就查一次，不等下一輪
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
