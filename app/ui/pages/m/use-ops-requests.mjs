// use-ops-requests：手機版主程式（ui/pages/m/m.js）setup() 本體的第 4 段（#2479 清債，只搬不改）。
// 原本在 m.js 第 1095～1449 行；順序不變，前面段落宣告的名字由參數傳進來，後面段落用到的名字從回傳值拿。
// 這段的函式執行時才會用到、但在後面段落才宣告的名字，原本同在一個 setup 裡；這裡先宣告成 let，主檔在那些名字宣告完之後呼叫 bindLate 補上。
import { pinMenuLabel } from '../../lib/chat/chat-pins.mjs'
import { opsNav, secretNav, termReqNav, permReqNav, HOME_TAB, opFailInChatBar } from '../../lib/mobile/mobile.mjs'
import {
  LAUNCH_GIVE_UP_MS, LAUNCH_POLL_MS, modelUsedOf, appearedIn, appearedModel, launchErrorText,
  launchProgressView
} from '../../lib/mobile/mobile-launch.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import {
  POLL_MS as SECRET_POLL_MS, TEXT as SECRET_TEXT, countdownText,
  errorText as secretError, normalizeList as secretList, nextToAsk,
  secretError as secretValidate
} from '../../lib/notice/secret-ask.mjs'
import { heldTitle, isHeldOptions } from '../../lib/notice/held.mjs'
import {
  ARM_MS as PQ_ARM_MS, POLL_MS as PQ_POLL_MS, RESULT_EVERY_MS as PQ_RESULT_MS,
  RESULT_TRIES as PQ_RESULT_TRIES, TEXT as PERMREQ_TEXT, askTitle as pqAskTitle,
  WATCH_MS as PQ_WATCH_MS, decideArgs as pqDecideArgs, errorText as pqError, normalizeList as pqList,
  resultOf as pqResult, stillPending as pqStill, watchOutcome as pqWatchOutcome,
  AUTOCLOSE_MS as PQ_AUTOCLOSE_MS, optionsView as pqOptionsView, riskView as pqRiskView,
  truncNote as pqTruncNote
} from '../../lib/notice/perm-ask.mjs'
import { QUIET_MS as PQ_QUIET_MS, askFor as pqAskFor, recordText as pqRecord, waitsChoice } from '../../lib/notice/ask-box.mjs'
import { createHold } from '../../lib/notice/hold-press.mjs'
import {
  POLL_MS as TQ_POLL_MS, TEXT as TERMREQ_TEXT,
  decideArgs as tqDecideArgs, errorText as tqError, normalizeList as tqList
} from '../../lib/term/term-ask.mjs'
import { resolveTyped } from '../../lib/partner-id.mjs'
import { MODEL_NOTE, opLineNote, opStep, runFor, showsInSheet, viewUpdater } from '../../lib/mobile/mobile-ops.mjs'
import { buildPartnerMenu } from '../../lib/partner/partner-menu.mjs'
import { headCallView } from '../../lib/call/head-call.mjs'
import {
  OP_LABEL, PI_MODEL_PICK_ERR, PI_MODEL_REMOTE_NOTE, opFormError, dialogEngine, partnerEngine,
  piModelChoices, sharedWhy
} from '../../lib/partner/partner-ops.mjs'
import { cleanPiModels } from '../../lib/launch/pi-models.mjs'
import { manageItems } from '../../lib/partner/archive.mjs'
import {
  acpListWhere, acpSwitchChoices, createOpRunner, makeOpRun, opDialogText, runPartnerOp
} from '../../lib/partner/partner-ops-ui.mjs'
import { createModelLoader, viewsSetter } from '../../lib/launch/local-models.mjs'
import { PENDING_TEXT } from '../../lib/launch/remote-models.mjs'
import { pickKeptWhenShown, usedModelLabel } from '../../lib/launch/remote-launch-models.mjs'
import { switchModelsFor } from '../../lib/launch/model-catalog.mjs'
import { mobileAskApi, mobileLaunchApi } from '../../lib/core/tauri.mjs'
import { deviceNameOf } from '../../lib/device/device-known.mjs'
import { isRoomChat, roomIdOf, roomPseudoFriend } from '../../lib/mobile/mobile-rooms.mjs'
import { PAGE_TAB } from '../../lib/mobile/mobile-fourth.mjs'
import { opsTransport, info, nav, fourthNav, lastChat, prefs, friends, nodeNames, banner, core, go } from './boot.mjs'

const { reactive, ref, computed, watch } = Vue

// 「晚點再說」：把這一筆記成已略過（下一輪不會又彈出同一筆），再退回上一頁（密碼、權限、終端三種請求共用）
const laterOf = (st, dismissed) => () => { if (st.cur) dismissed.add(st.cur.id); history.back() }

export function useOpsRequests({
  togglePinChat, rowPress, roomRowOf, groupItems, chatFriend, fourthPage, openLoginPage, lch, lchData,
  acctSigned, lchModelLoader, lchModelChoice, lchModel, lchReq, lchFormErr, loadLaunchers, lchStep2,
  closeLaunch, reloginDrawer, chatPaneEl
}) {
    let acct
    // 第 2 步才去讀型號清單（切回第 1 步再回來不重讀；要重讀按「再查一次」）。放在這裡：廠牌卡要用到後面才宣告的 acctAllDevs，watch 一建立就會算一次
    watch(() => [lchStep2.value, lch.node, lchModelChoice.value.kind === 'list' ? lchModelChoice.value.vendor : ''], ([step2, , vendor]) => { if (step2 && vendor) lchModelLoader.ensure(vendor) })
    // 下拉不顯示了（那台的旗標沒了、換了廠牌或開法）：選擇一起清掉。留著的話，送出會一直被「請重新選一次型號」擋下，畫面上卻沒有地方可以重選
    watch(() => lchModel.value.show, () => { lch.model = pickKeptWhenShown(lchModel.value, lch.model) })
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    async function trackLaunch(t) {
      const stop = Date.now() + LAUNCH_GIVE_UP_MS
      let used = '', label = ''   // 那台回報的實際型號（model_used）：這一輪沒查到時沿用之前的，不拿選的值頂替；label＝它的顯示名（用那台的清單查，查不到就是代號本身）
      while (lch.id === t.id && Date.now() < stop) {
        await sleep(LAUNCH_POLL_MS)
        let row = null
        try { row = ((await mobileLaunchApi.launchers([t.id]))?.launches ?? []).find(l => l.id === t.id) } catch { /* 下一輪再問 */ }
        if (row?.status === 'ok' || row?.status === 'unconfirmed') await core.refreshRoster()
        const before = used
        used = modelUsedOf(row, used)
        if (used !== before) label = usedModelLabel(lchData.machines[t.node]?.launcher, used)   // 只在拿到新的型號時查一次（查不到的 console 記錄不會每 3 秒重複）
        const appeared = appearedIn(friends.value, t.node, t.name)
        const v = launchProgressView(row, appeared, t.name, appeared ? appearedModel(friends.value, t.node, t.name) : '', { used, picked: t.model, label })
        if (lch.id !== t.id) return
        Object.assign(lch, { vphase: v.phase, text: v.text })
        if (appeared) {
          lch.friendId = resolveTyped(friends.value, t.node, t.name, { live: true })?.id ?? ''
          if (!(nav.tab === PAGE_TAB && fourthPage.value?.kind === 'launch')) banner.value = { id: lch.friendId, nick: t.name, line: '已經開好了，點一下開始對話', status: 'online', hue: 200 }
          return
        }
        if (v.phase === 'failed') return
      }
      if (lch.id === t.id) Object.assign(lch, { vphase: 'waiting', text: '還沒看到新視窗出現在名單上。可以稍後再看看名單。' })
    }
    async function submitLaunch() {
      lch.error = lchFormErr.value
      if (lch.error || lch.busy) return   // 不能開的電腦（不在線、沒開放、沒登入）或欄位不對：不送出
      lch.busy = true
      try {
        const name = lch.name.trim()
        const body = lchReq.value
        if (!body) throw new Error('請選一個 pi 的模型')
        const r = await mobileLaunchApi.launch(body)
        if (!r?.id) throw new Error('送出失敗')
        Object.assign(lch, { phase: 'progress', id: r.id, since: Date.now(), friendId: '', detail: '', ...(({ phase, text }) => ({ vphase: phase, text }))(launchProgressView(null, false)) })
        void trackLaunch({ id: r.id, node: lch.node, name, model: body.model ?? '' })
      } catch (e) { lch.error = launchErrorText(e.message) } finally { lch.busy = false }
    }
    // 開好了「開始對話」：收起內頁並直接切到對話分頁（對話分頁就是那一位，#1438）；不再多推「進那一則」的記錄，返回鍵不會多按一次（#1442）
    function openLaunched() {
      const id = lch.friendId
      if (!id) return
      if (!core.friends.get(id)) { closeLaunch(); return }
      lastChat.value = id; banner.value = null
      fourthNav.closePage(HOME_TAB)
    }
    // ---------- 「⋯」選單：管理這位夥伴的視窗（詳情、改名、切換模型、關閉視窗、換班接手；離線的只有喚醒） ----------
    // 判斷全部用 lib/partner/partner-ops.mjs 的 menuItems／opFormError／opProgressView，手機不另寫一套。手機只下指令，視窗在那台電腦上
    const opsCtx = computed(() => ({ machines: lchData.machines, loaded: lchData.loaded, signedIn: acctSigned(), authError: acct.value.error, friends: friends.value, nonWindowNodes: [info.node], phone: true }))   // phone：剛開不久那句取手機句（#2735）
    // 選單對象：預設是對話頁上那一位；從名單長按叫出來時是被按的那一列（opsTargetId，選單收起就清掉）
    const opsTargetId = ref('')
    const rowFriendOf = id => {
      if (isRoomChat(id)) { const row = roomRowOf(roomIdOf(id)); return row ? roomPseudoFriend(row) : null }
      return friends.value.find(x => x.id === id) ?? null
    }
    const opsFriend = computed(() => (opsTargetId.value ? rowFriendOf(opsTargetId.value) : chatFriend.value))
    const headWake = computed(() => headCallView(chatFriend.value, opsCtx.value).kind === 'wake')   // 對話頁右上角：離線可喚醒時換成紅色喚醒圖示（#1866）
    const opsItems = computed(() => (opsFriend.value ? manageItems(opsFriend.value, opsCtx.value) : []))
    // 選單畫面上的列：手機對話頁上方沒有按鈕列，管理項目都在這裡；喚醒、切換模型排最前面，其餘順序和電腦版一致。
    // 這位夥伴永遠用不到的不列（在線的喚醒、一般視窗的重開／移除…），暫時不能用的反灰寫原因（規則在 mobile-ops.mjs phoneOpApplies）
    const opsRows = computed(() => buildPartnerMenu(opsFriend.value, opsCtx.value, 'phone'))   // 四個入口共用的組選單函式（#1559，lib/partner/partner-menu.mjs）
    const opsView = computed(() => sharedWhy(opsRows.value))   // 同一個原因只在選單最上方寫一次
    const ops = reactive({ phase: 'menu', newName: '', note: '', ack: false, model: '', error: '', view: null })
    // 內建通道工作者（Gemini）的型號清單（#2355 P4）：工作者在別台電腦，清單讀那台回報的摘要（跟電腦版同一個讀取器、同一套說法）；Grok 沒有清單＝手動輸入
    const opsAcpWhere = computed(() => acpListWhere(opsFriend.value, { selfNode: info.node, canReadLocal: false, canReadRemote: true }))
    const opsAcpViews = ref({})
    const opsAcpLoader = createModelLoader({
      where: 'remote',
      fetch: async ({ force, retry }) => {
        if (force || retry || !lchData.loaded) { await loadLaunchers(); if (!lchData.loaded) throw new Error(lchData.error || '查不到那台的設定') }
        return lchData.machines[opsFriend.value?.node]?.launcher ?? null
      },
      onChange: viewsSetter(opsAcpViews),
    })
    // 還沒有讀取結果的第一拍也算「正在讀取」：不能先露出一個空的輸入框，等清單回來又換成下拉
    const opsAcpView = computed(() => (opsAcpWhere.value ? opsAcpViews.value.gemini ?? { state: 'pending', models: [], note: PENDING_TEXT, canRetry: false, loading: true } : null))
    const opsAcpReading = computed(() => opsAcpView.value?.state === 'pending')
    const opsAcp = computed(() => acpSwitchChoices(opsFriend.value, { list: opsAcpView.value?.models ?? [] }))
    const opsAcpNote = computed(() => opsAcpView.value?.note ?? '')
    const opsAcpCanRetry = computed(() => Boolean(opsAcpView.value?.canRetry) && !opsAcpView.value?.loading)
    const opsAcpRetryLabel = computed(() => opsAcpView.value?.retryLabel || '再查一次')
    const reloadOpsAcp = () => { if (opsAcpWhere.value) void opsAcpLoader.load('gemini', { force: true }) }
    // 進到「切換模型」才去讀；離開（返回選單、收起）就丟掉結果，下次進來重讀。清單晚到時，預設選目前用的那個
    watch(() => [ops.phase, opsFriend.value?.id, opsAcpWhere.value], ([phase, , where]) => {
      if (phase === 'model' && where) opsAcpLoader.ensure('gemini')
      else if (phase !== 'model') { opsAcpLoader.reset(); opsAcpViews.value = {} }
    })
    watch(() => opsAcp.value.models, models => { if (ops.phase === 'model' && models.length && !models.some(m => m.id === ops.model)) ops.model = opsAcp.value.selected })
    const opsText = computed(() => opDialogText(ops.phase, opsFriend.value?.agent || opsFriend.value?.nick || '', opsFriend.value?.device || '', dialogEngine(opsFriend.value), { hasList: opsAcp.value.models.length > 0 || opsAcpReading.value }))   // 讀取中也不叫人輸入代號（輸入框這時候不顯示）
    const opsTitle = computed(() => (ops.phase === 'menu' ? (opsFriend.value?.nick ?? '') : opsText.value.title || OP_LABEL[ops.phase] || ''))
    const opsModels = switchModelsFor('claude'), opsModelNote = MODEL_NOTE   // Claude 只有別名（跟電腦版同一份：fable、opus、sonnet、haiku）
    const opsIsPi = computed(() => ['pi', 'acp'].includes(partnerEngine(opsFriend.value)))   // pi 與內建通道的工作者沒有固定的模型清單：改成輸入框（Claude 的常用清單對它們不適用）
    // pi 的模型下拉選單（#443／#444）：那台開放遠端管理時，啟動設定摘要會帶它的 pi 能用的模型；沒有就退回輸入框並說明
    const opsPiChoices = computed(() => {
      const f = opsFriend.value
      if (partnerEngine(f) !== 'pi') return { groups: [], selected: '' }
      return piModelChoices(cleanPiModels(lchData.machines?.[f.node]?.launcher?.pi_models), f.model)
    })
    const opsPiNote = computed(() => (partnerEngine(opsFriend.value) === 'pi' && !opsPiChoices.value.groups.length ? PI_MODEL_REMOTE_NOTE : ''))
    const opsRuns = ref({})   // 對話頁頂端的進度，依夥伴位址分開存（#928）：{ [friend.id]: { op, view } }
    const opsBanner = computed(() => opLineNote(runFor(opsRuns.value, chatFriend.value?.id)))
    let opsToken = 0
    // 名單列長按／右鍵叫出選單：蓋在目前的分頁上（不切到對話頁），對象是被按的那一列
    // 長按放開手指時，有些環境會補一個 click，落在剛長出來的選單上（可能正好是某一項或背景）：選單剛開、手指剛放開的零點四秒內，選單裡的 click 不算數（#1479）
    let rowMenuAt = 0
    const ROW_MENU_GUARD_MS = 400
    const opsClickGuard = e => { if (opsTargetId.value && Date.now() - Math.max(rowMenuAt, rowPress.lastAt()) < ROW_MENU_GUARD_MS) { e.stopPropagation(); e.preventDefault() } }
    function openRowMenu(id) {
      if (nav.sheet || fourthNav.busy() || !rowFriendOf(id)) return
      opsTargetId.value = id
      rowMenuAt = Date.now()
      Object.assign(ops, { phase: 'menu', newName: rowFriendOf(id)?.agent ?? '', note: '', ack: false, model: '', error: '', view: null })
      opsToken++
      go({ tab: nav.tab, sheet: 'ops', chat: nav.chat })
      void loadLaunchers()
    }
    watch(() => nav.sheet, s => { if (s !== 'ops') opsTargetId.value = '' })
    const opsPinLabel = computed(() => (opsTargetId.value ? pinMenuLabel(prefs.chatPins, opsTargetId.value) : ''))
    function pickPin() {
      const id = opsTargetId.value
      if (!id) return
      history.back()
      togglePinChat(id)
    }
    function openOps() {
      if ((!opsItems.value.length && !groupItems.value.length) || nav.sheet) return
      opsTargetId.value = ''
      Object.assign(ops, { phase: 'menu', newName: chatFriend.value?.agent ?? '', note: '', ack: false, model: '', error: '', view: null })
      opsToken++
      go(opsNav())
      void loadLaunchers()   // 各台電腦的在線與開放狀態（選單的可按條件）
    }
    function pickOp(op) {
      const item = opsItems.value.find(i => i.key === op)
      if (!item || !item.ok) return
      ops.error = ''
      if (op === 'archive' || op === 'unarchive') { history.back(); void setArchived(opsFriend.value, op === 'archive'); return }
      if (opStep(op) === 'run') void submitOp(op)
      else {
        if (op === 'model' && opsPiChoices.value.groups.length) ops.model = opsPiChoices.value.selected
        if (op === 'model' && opsAcp.value.models.length) ops.model = opsAcp.value.selected
        ops.phase = op
      }
    }
    async function submitOp(op) {
      const f = opsFriend.value
      if (!f) return
      const item = opsItems.value.find(i => i.key === op)
      const input = { newName: ops.newName, model: ops.model, note: ops.note, ack: ops.ack }
      const piGroups = op === 'model' ? opsPiChoices.value.groups : []
      if (piGroups.length && !piGroups.some(g => g.options.some(o => o.value === input.model))) { ops.error = PI_MODEL_PICK_ERR; return }
      const acpList = op === 'model' ? opsAcp.value.models : []
      if (acpList.length && !acpList.some(m => m.id === input.model)) { ops.error = '請從清單選一個模型'; return }
      const err = opFormError(f, op, input, item)
      if (err) { ops.error = err; return }
      const inSheet = showsInSheet(op)
      if (inSheet) ops.phase = 'info'
      else history.back()
      await execOp(f, op, input)
    }
    // 送出並顯示進度（#1800）：詳情的進度留在選單裡；其他動作就地顯示在對話頁頂端，成功幾秒後自己消失、失敗附「重試」。
    // 非詳情的操作（含封存）與電腦版共用同一份 createOpRunner：連按只認最後一次、重試、自動消失都在那裡
    const opsRunState = { get runs() { return opsRuns.value }, set runs(v) { opsRuns.value = v } }
    // 封存／取消封存：記在帳號層（後台），立刻重新拉名單；結果用共用的結果提示說明
    // 失敗不在這裡出提示：createOpRunner 會出一次（電腦手機同一份），這裡再出就變兩次
    const onArchived = async r => {
      if (!r.ok) return
      await core.refreshRoster()
      showResult('ok', r.text)
    }
    // 失敗：人正在「對話」分頁看著那位夥伴的對話（底部那一條看得到）才留在那一條上；從夥伴分頁的名單長按叫出選單、對話沒開著時，仍跳結果提示（不會無聲失敗）
    const opRunner = createOpRunner({ api: opsTransport, state: opsRunState, run: makeOpRun({ onArchived }), failInBar: f => opFailInChatBar(f?.id, { tab: nav.tab, lastChat: lastChat.value }), onDone: d => { void afterOpDone(d) } })
    async function afterOpDone({ op }) {
      if (op === 'archive' || op === 'unarchive') return
      await core.refreshRoster()   // 狀態與名字變了：重新拉名單；對話鍵是夥伴代號，改名不換鍵，進度、釘選與正在看的對話都不用搬
    }
    async function execOp(f, op, input) {
      if (!showsInSheet(op)) { await opRunner.start(f, op, input); return }
      const token = ++opsToken
      await runPartnerOp(opsTransport, f, op, input, {
        onUpdate: viewUpdater(ops, token, () => opsToken),
        cancelled: () => token !== opsToken,
      })
    }
    const setArchived = (f, archived) => (f ? opRunner.start(f, archived ? 'archive' : 'unarchive', {}) : Promise.resolve(null))
    const retryInfo = () => { const f = opsFriend.value; if (f) void execOp(f, 'info', {}) }
    // 狀態列（#1907）：手指按著時暫停自動消失的倒數，放開再繼續
    const holdRun = () => { const f = chatFriend.value; if (f) opRunner.hold(f.id) }
    const releaseRun = () => { const f = chatFriend.value; if (f) opRunner.release(f.id) }
    // ---------- 別台電腦／雲端代理要密碼（#26 第二期）：跳出確認面板，本人輸入後在 Rust 端加密才送出 ----------
    // 查清單、取公鑰、加密、送回全在 Rust 端（android_secret_*）；這裡只顯示說明與收輸入。沒登入或後台還沒部署就靜默略過
    const sec = reactive({ cur: null, secret: '', error: '', busy: false, left: 0, openErr: '' })
    const secDismissed = new Set()
    let secTimer = 0
    const secCountdown = computed(() => countdownText(sec.left))
    const secClose = () => { clearInterval(secTimer); sec.secret = ''; sec.cur = null; sec.busy = false; sec.openErr = '' }
    // 「開啟登入頁」：交給系統開（手機的 WebView 不認 target=_blank）；開不了就講白話、按鈕留著可再按
    const secOpenPage = async () => {
      const url = sec.cur?.link
      if (!url) return
      sec.openErr = ''
      sec.openErr = await openLoginPage(url, SECRET_TEXT.openFail)
    }
    async function checkSecrets() {
      if (sec.busy || sec.cur || nav.sheet || !acct.value.signed_in || document.visibilityState !== 'visible') return
      let list
      try { list = secretList(await mobileAskApi.secretPending()) } catch { return /* 出口已留警告記錄，下一輪再查 */ }
      const next = nextToAsk(list.filter(r => !reloginDrawer.claims(r)), secDismissed)   // 重新登入抽屜管的那一筆不另外跳密碼框（#2557）
      if (!next || nav.sheet) return
      Object.assign(sec, { cur: next, secret: '', error: '', busy: false, left: next.secondsLeft, openErr: '' })
      clearInterval(secTimer)
      secTimer = setInterval(() => { if (sec.left > 0) sec.left -= 1; else { secDismissed.add(sec.cur?.id); history.back() } }, 1000)
      go(secretNav())
    }
    async function answerSecret(deny) {
      const cur = sec.cur
      if (!cur || sec.busy) return
      if (!deny) { const err = secretValidate(sec.secret); if (err) { sec.error = err; return } }
      sec.busy = true; sec.error = ''
      const value = deny ? null : sec.secret
      sec.secret = ''
      try { await mobileAskApi.secretReply(cur.id, value); history.back() }
      catch (e) { sec.error = secretError(e); sec.busy = false }
    }
    const laterSecret = laterOf(sec, secDismissed)
    watch(() => nav.sheet, s => { if (s !== 'secret' && sec.cur) secClose() })
    document.addEventListener('visibilitychange', () => { void reloginDrawer.tick(); void reloginDrawer.poll(); void checkSecrets() })
    setInterval(() => { void checkSecrets() }, SECRET_POLL_MS)
    // #2038 PR-5：沒登入時 core 是 null（原本的 listen 不需要 core）；沒登入時 Rust 不會響門鈴，不訂閱沒有差別
    core?.hub.on('relay-bell', () => { void reloginDrawer.poll(); void checkSecrets() })
    // ---------- 手機回答權限框（#853）：電腦上的夥伴在問權限，跳出全文和選項，按一個就送那個數字
    // 全文只給本人看（不寫儲存、不進紀錄、不放系統通知）；沒登入或後台還沒部署就靜默略過；門鈴沒有內容
    // friendId：這一筆接在哪位夥伴的對話最下面（asn#2439）；空字串＝跳底部抽屜。choice：本人按了第幾項。兩種畫法共用這一份狀態與保護
    const pq = reactive({ cur: null, armed: false, busy: false, error: '', waiting: false, result: null, friendId: '', choice: 0 })
    const pqDismissed = new Set()
    const pqQuietId = ref('')   // 剛在哪位的框按過：名單上的畫面字還沒更新的那段時間，不另外冒出沒有按鈕的框
    let pqArmTimer = 0, pqResultTimer = 0, pqWatchTimer = 0, pqAutoTimer = 0, pqQuietTimer = 0
    const pqWatchStop = () => { clearInterval(pqWatchTimer); pqWatchTimer = 0 }
    const pqClose = () => { pqWatchStop(); clearTimeout(pqAutoTimer); clearTimeout(pqArmTimer); clearInterval(pqResultTimer); Object.assign(pq, { cur: null, armed: false, busy: false, error: '', waiting: false, result: null, friendId: '', choice: 0 }) }
    const pqChat = () => (nav.tab === HOME_TAB && chatFriend.value && !chatFriend.value.room ? chatFriend.value : null)   // 正在看的那一則一對一對話
    // 外來訊息確認框：請求不帶種類，靠兩顆按鈕的字認；標題與提醒字改成外來訊息的版本
    const permHeld = computed(() => isHeldOptions(pq.cur?.options))
    const permReqTitle = computed(() => pqAskTitle(pq.cur?.deviceName, pq.cur?.window))
    const permShownTitle = computed(() => permHeld.value ? heldTitle(pq.cur?.window) : permReqTitle.value)
    const pqDeviceName = node => deviceNameOf(node, { nodeNames: nodeNames.value, friends: friends.value })
    // 正在看的那位有請求：接在那則對話裡，不跳抽屜；別位的、或沒在看對話時，照舊跳抽屜
    async function checkPermReqs() {
      // 抽屜開著、或正在送出／等結果時不換；已經接在對話裡的那一筆不擋別人的抽屜
      const held = () => pq.busy || pq.waiting || (pq.cur && !pq.friendId)
      if (held() || sec.cur || (nav.sheet && !pqChat()) || !acct.value.signed_in || document.visibilityState !== 'visible') return
      let list
      try { list = pqList(await mobileAskApi.permReqList(), pqDeviceName) } catch { return /* 出口已留警告記錄，下一輪再查 */ }
      const here = pqChat(), mine = here ? pqAskFor(list, here) : null
      const next = mine && mine.id !== pq.cur?.id ? mine : nextToAsk(list.filter(r => r !== mine), pqDismissed)
      if (!next || next.id === pq.cur?.id || held()) return
      const friendId = next === mine ? here.id : ''
      if (!friendId && nav.sheet) return
      pqClose()
      Object.assign(pq, { cur: next, friendId })
      pqArmTimer = setTimeout(() => { pq.armed = true }, PQ_ARM_MS)
      if (!friendId) go(permReqNav())
      pqWatchStart()
    }
    // 框開著時每 5 秒看一次這筆還在不在：電腦撤回不會通知手機，不查的話按鈕會一直留著（#921）。
    // 只在框開著而且畫面在前景時查；關框或切到背景就停；查不到（失敗）不當成結束
    async function pqWatchTick() {
      const cur = pq.cur
      if (!cur || pq.busy || pq.waiting || pq.result || document.visibilityState !== 'visible') return
      let alive = null
      try { alive = pqStill(await mobileAskApi.permReqList(), cur.id) } catch { return /* 出口已留警告記錄，下一輪再查 */ }
      const out = pqWatchOutcome(alive)
      if (out && pq.cur === cur && !pq.busy && !pq.waiting && !pq.result) { pqWatchStop(); pq.result = out; pqAutoArm() }
    }
    // 電腦那邊已經處理掉、本人沒按過：顯示一行字，約 2 秒後自己收框（只有輪詢這條會走到；按了選項之後的 cancelled 不自動收）。
    // 計時器到了要確認還是同一筆；切到背景會清掉，回前景再重排
    function pqAutoArm() {
      clearTimeout(pqAutoTimer); pqAutoTimer = 0
      const cur = pq.cur
      if (!cur || !pq.result?.auto || document.visibilityState !== 'visible') return
      pqAutoTimer = setTimeout(() => { pqAutoTimer = 0; if (pq.cur === cur && pq.result?.auto) pqEnd() }, PQ_AUTOCLOSE_MS)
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
    const pqEnd = () => (pq.friendId ? pqBoxEnd(true) : laterPermReq())
    function pqWatchStart() {
      pqWatchStop()
      if (pq.cur && !pq.result && document.visibilityState === 'visible') pqWatchTimer = setInterval(() => { void pqWatchTick() }, PQ_WATCH_MS)
    }
    function pqWaitResult(id) {
      let tries = 0
      pq.waiting = true
      clearInterval(pqResultTimer)
      pqResultTimer = setInterval(async () => {
        tries += 1
        let r = null
        try { r = pqResult(await mobileAskApi.permReqList(), id) } catch { /* 出口已留警告記錄，下一輪再查 */ }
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
      try { await mobileAskApi.permReqDecide(args); pqDismissed.add(cur.id); pqWaitResult(cur.id) }
      catch (e) { pq.error = pqError(e); pq.busy = false }
    }
    const laterPermReq = laterOf(pq, pqDismissed)
    // #1445：照原本的選項顯示、危險提示（只從電腦端的代碼查表，不從本文推斷）、要小心的放行類按住一秒才算
    const permOpts = computed(() => pqOptionsView(pq.cur))
    const permRisk = computed(() => pqRiskView(pq.cur))
    const permTrunc = computed(() => pqTruncNote(pq.cur))
    const permHold = createHold({ onDone: n => { void decidePermReq(n) }, vibrate: ms => { if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(ms) }, state: reactive({ key: null }) })   // 沒真的點過畫面時瀏覽器不准震，也不要叫
    watch(() => [pq.cur?.id, pq.busy, pq.waiting], () => permHold.cancel())
    // 按住到一半 App 被切走、失去焦點：取消（不能在背景按滿送出；asn真 審查）
    window.addEventListener('blur', () => permHold.cancel())
    document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') permHold.cancel() })
    const permPress = o => { if (!o.hold) void decidePermReq(o.n) }   // 點一下只算不用按住的；要按住的放開時的 click 不算
    function permHoldStart(o) { if (o.hold && !pq.busy && pq.armed) permHold.start(o.n) }
    function permHoldKey(o, e) { if (o.hold && !pq.busy && pq.armed && permHold.keyDown(o.n, e)) e.preventDefault() }
    watch(() => nav.sheet, s => { if (s !== 'permreq' && pq.cur && !pq.friendId) { pqClose(); if (pqChat()) void checkPermReqs() } })
    // 接在對話裡的那筆有結果了：在那位的對話留一行、收框。本人沒按過、電腦自己處理掉的（auto）由 pqAutoArm 收，不留記錄
    watch(() => pq.result, r => {
      if (!r || r.auto || !pq.friendId) return
      // 走對話窗格那一條的固定函式：不給識別鍵＝不上底部條、只在那位的對話尾端留一行
      chatPaneEl.value?.say?.({ text: pqRecord(pq.cur, pq.choice, r), friendId: pq.friendId, record: true })
      pqBoxEnd(r.ok === true)
    })
    // 換到別則或離開對話：框收掉（送出中、等結果的留著，結果照樣記回那位的對話）；進到一則一對一對話就查一次，不等下一輪
    watch(() => pqChat()?.id ?? '', id => {
      if (pq.friendId && pq.friendId !== id && !pq.busy && !pq.waiting) pqClose()
      if (id) void checkPermReqs()
    })
    watch(() => waitsChoice(pqChat()), on => { if (on) void checkPermReqs() })   // 名單剛變成「停著等人選」：馬上拿選項
    const permView = computed(() => ({ opts: permOpts.value, risk: permRisk.value, trunc: permTrunc.value, held: permHeld.value }))
    const permOn = { press: permPress, holdStart: permHoldStart, holdEnd: () => permHold.cancel(), holdKey: permHoldKey, holdKeyUp: e => permHold.keyUp(e) }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { pqWatchStart(); pqAutoArm() } else { pqWatchStop(); clearTimeout(pqAutoTimer); pqAutoTimer = 0 } void checkPermReqs() })
    setInterval(() => { void checkPermReqs() }, PQ_POLL_MS)
    core?.hub.on('relay-bell', () => { void checkPermReqs() })
    // ---------- 電腦要往終端送字／代答提問（#285、#296）：跳出確認面板，本人按確認或拒絕；桌面才能建立請求，手機只能決定 ----------
    // 預覽文字只給本人看（不寫儲存、不進 console）；沒登入或後台還沒部署就靜默略過；通知只敲門鈴，不帶內容
    const tq = reactive({ cur: null, choice: null, error: '', busy: false, left: 0 })
    const tqDismissed = new Set()
    let tqTimer = 0
    const tqCountdown = computed(() => countdownText(tq.left))
    const tqClose = () => { clearInterval(tqTimer); tq.cur = null; tq.choice = null; tq.busy = false }
    const tqDeviceName = node => deviceNameOf(node, { nodeNames: nodeNames.value, friends: friends.value })
    async function checkTermReqs() {
      if (tq.busy || tq.cur || sec.cur || nav.sheet || !acct.value.signed_in || document.visibilityState !== 'visible') return
      let list
      try { list = tqList(await mobileAskApi.termReqList(), tqDeviceName) } catch { return /* 出口已留警告記錄，下一輪再查 */ }
      const next = nextToAsk(list, tqDismissed)
      if (!next || nav.sheet) return
      Object.assign(tq, { cur: next, choice: null, error: '', busy: false, left: next.secondsLeft })
      clearInterval(tqTimer)
      tqTimer = setInterval(() => { if (tq.left > 0) tq.left -= 1; else { tqDismissed.add(tq.cur?.id); history.back() } }, 1000)
      go(termReqNav())
    }
    async function decideTermReq(decision) {
      const cur = tq.cur
      if (!cur || tq.busy) return
      const args = tqDecideArgs(cur, decision, tq.choice)
      if (!args) { tq.error = TERMREQ_TEXT.pickFirst; return }
      tq.busy = true; tq.error = ''
      try { await mobileAskApi.termReqDecide(args); history.back() }
      catch (e) { tq.error = tqError(e); tq.busy = false }
    }
    const laterTermReq = laterOf(tq, tqDismissed)
    watch(() => nav.sheet, s => { if (s !== 'termreq' && tq.cur) tqClose() })
    document.addEventListener('visibilitychange', () => { void checkTermReqs() })
    setInterval(() => { void checkTermReqs() }, TQ_POLL_MS)
    core?.hub.on('relay-bell', () => { void checkTermReqs() })
    const bindLate = v => { ({ acct = acct } = v) }
    return {
      submitLaunch, openLaunched, opsTargetId, opsFriend, headWake, opsItems, opsRows, opsView, ops,
      opsAcpReading, opsAcp, opsAcpNote, opsAcpCanRetry, opsAcpRetryLabel, reloadOpsAcp, opsText, opsTitle,
      opsModels, opsModelNote, opsIsPi, opsPiChoices, opsPiNote, opsBanner, opsClickGuard, openRowMenu,
      opsPinLabel, pickPin, openOps, pickOp, submitOp, setArchived, retryInfo, holdRun, releaseRun, sec,
      secCountdown, secOpenPage, answerSecret, laterSecret, pq, permReqTitle, permShownTitle,
      pqDeviceName, decidePermReq, laterPermReq, permHold,
      permView, permOn, pqQuietId, tq, tqCountdown, decideTermReq, laterTermReq, bindLate
    }
}
