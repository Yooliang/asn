// use-account-switch：手機版主程式（ui/pages/m/m.js）setup() 本體的第 3 段（#2479 清債，只搬不改）。
// 原本在 m.js 第 709～1094 行；順序不變，前面段落宣告的名字由參數傳進來，後面段落用到的名字從回傳值拿。
// 這段的函式執行時才會用到、但在後面段落才宣告的名字，原本同在一個 setup 裡；這裡先宣告成 let，主檔在那些名字宣告完之後呼叫 bindLate 補上。
import { ATTRS_ANDROID } from '../../shells/platform-attrs.mjs'
import { phoneFpMark } from '../../lib/device/fp-mark.mjs'
import { launchEligibility } from '../../lib/mobile/mobile-launch.mjs'
import { createReloginDrawer } from '../../lib/account/relogin-drawer.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import { TEXT as SECRET_TEXT } from '../../lib/notice/secret-ask.mjs'
import {
  accountDeviceRows, accountLoginLost, deviceLoginLost, loginLostNotices, fetchRoster,
  ROSTER_POLL_MS
} from '../../lib/account/account-roster.mjs'
import {
  POLL_MS as SETUP_POLL_MS, SETUP_TEXT, setupErrorText, setupStateOf, setupStep, setupLeadOf
} from '../../lib/mobile/mobile-setup.mjs'
import {
  LOGIN_TEXT, POLL_MS as LOGIN_POLL_MS, VENDORS as LOGIN_VENDORS, fetchView, loginErrorText,
  requestView, secondsLeft
} from '../../lib/mobile/mobile-device-login.mjs'
import { loadCloudNodes, saveCloudNodes, nextCloudNodes, sameNodes } from '../../lib/account/cloud-memory.mjs'
import {
  GUIDE_TEXT, GUIDE_VENDORS, guideRows, guideVisible, guideReshowVisible, useGuideHidden
} from '../../lib/device/new-computer-guide.mjs'
import { STATE } from '../../lib/device/device-state.mjs'
import { createSwitchTracker, switchRowKey, switchResultOf, switchBusyNode } from '../../lib/account/switch-result.mjs'
import { viewUpdater } from '../../lib/mobile/mobile-ops.mjs'
import { createReportScheduler, reportsDue } from '../../lib/core/report-reload.mjs'
import {
  isSwitchTarget, acctPageTitle, acctHeadView, acctButtonDevices, acctRosterView, acctClaudeRemote,
  acctDeviceTree, acctNeedsLoad, acctSheetView, confirmText as acctConfirmText,
  runAcctSwitch, acctResultToast, acctTabOf, createReportPrefetch, isFailedReport, acctReportEntry
} from '../../lib/mobile/mobile-acct.mjs'
import { acctErrorText } from '../../lib/account/acct-error.mjs'
import {
  dropSlot, moveDevice, deviceRowLine, pruneRemoved, removeDevice, reorderDevice, restoreDevice,
  showDevice, visibleRows, canRemoveRow, canShowBackRow, DEVICE_TEXT
} from '../../lib/device/device-order.mjs'
import { activeFriends } from '../../lib/partner/archive.mjs'
import { isMergedAway, isNoticeFriend } from '../../lib/notice/notice.mjs'
import { mobileAskApi, mobileSetupApi, openLink } from '../../lib/core/tauri.mjs'
import { joinKnown, removedDevices } from '../../lib/device/device-known.mjs'
import { PAGE_TAB, acctPage } from '../../lib/mobile/mobile-fourth.mjs'
import {
  acctTransport, info, nav, fourthNav, friends, conn, nodeOrder, nodeFacts, nodeNames, nodeAsn, devPrefs,
  prefs, notifyResult, go
} from './boot.mjs'

const { reactive, ref, computed, watch } = Vue

export function useAccountSwitch({
  groups, back, fourthPage, kp, loadKnown, reaccept, dn, vp, replaceFlow, openLoginPage, askBeforeLeave,
  lchData, lchCtx, loadLaunchers, openLaunch
}) {
    let pqDeviceName
    // ---------- 設備卡「切換 Claude 帳號」：選帳號 → 確認 → 送出並等對方電腦回報 ----------
    const acctKeys = computed(() => new Set(acctButtonDevices(groups.value, info.node).filter(g => !devPrefs.deviceRemoved.includes(g.node)).map(g => g.key)))
    // 整頁＝電腦版「設備與帳號」：資料用電腦版同一份整理函式；別台電腦的帳號逐台向後台讀（只讀選到的那台）
    const acctSw = reactive({ phase: 'pick', page: 'list', tab: 'devices', node: '', picked: '', reports: {}, view: null })
    // 帳號列表（#374）：進「設備與帳號」讀一次，開著時每 5 分鐘再讀（跟電腦版同一個節奏）；
    // 讀不到沿用上一次讀成功的，從沒成功過才是 null（畫面退回各台自己回報的）
    const acctRoster = ref(null)
    const loadRoster = async () => { acctRoster.value = await fetchRoster(acctTransport.acctRoster, undefined, acctRoster.value) }
    void loadRoster()   // 對話底部用量列的帳號信箱也查這份列表（#2708），不能等開了帳號頁才讀
    setInterval(() => { if (fourthPage.value?.kind === 'acct' && document.visibilityState === 'visible') void loadRoster() }, ROSTER_POLL_MS)
    watch(() => nav.tab, t => { if (t === 'notice') void loadRoster() })   // 進通知分頁補讀一次：底部去處列的「登入已恢復就不列」靠這份列表（#2730）
    const acctMy = computed(() => acctRosterView(acctRoster.value, { friends: friends.value, nodeNames: nodeNames.value, selfNode: info.node }))
    const cloudMem = ref(loadCloudNodes())   // 本機記住「上次判成雲端」的節點，離線時標示才不會消失
    const acctAllDevs = computed(() => acctDeviceTree({ cloudNodes: cloudMem.value, friends: friends.value, nodeNames: nodeNames.value, nodeFacts: nodeFacts.value, nodeOrder: nodeOrder.value, deviceOrder: devPrefs.deviceOrder, shown: devPrefs.deviceShown, removed: devPrefs.deviceRemoved, selfNode: info.node, reports: acctSw.reports, launchers: lchData.machines, machines: lchData.machines, asn: nodeAsn.value, pins: prefs.chatPins, roster: acctRoster.value }))
    // 整台離線、夥伴全封存、沒未讀的設備不列頁籤；收在「已隱藏的設備」，可手動顯示
    watch(acctAllDevs, rows => { const next = nextCloudNodes(cloudMem.value, rows); if (!sameNodes(next, cloudMem.value)) { cloudMem.value = next; saveCloudNodes(next) } })
    const acctDevs = computed(() => visibleRows(acctAllDevs.value))   // 列表＝全部設備（含已隱藏，淡色標「已隱藏」）；永久移除的收在底部
    // 認得的電腦紀錄和設備列對起來（列的 key 就是紀錄的 node，指紋圖示用）；永久移除的、只剩紀錄的收進「已移除的設備」一塊（名單還沒讀到時不列）
    const joined = computed(() => joinKnown(acctAllDevs.value, kp.list))
    const removedBlock = computed(() => removedDevices(acctAllDevs.value, kp.list))
    const acctRowLine = d => deviceRowLine(d)
    // 設備列表元件（parts/device-list.mjs，#1763 C7a）要的版面與兩個小函式：指紋小圖示（不含本機）與「已擋下」
    const deviceListLayout = ATTRS_ANDROID.layout
    const peerBlockedLayout = ATTRS_ANDROID.layout   // 「被擋下的提示」的版面（手機是 stack；畫面在 parts/known-peers.mjs，行為仍在這個檔）
    const deviceDetailLayout = ATTRS_ANDROID.layout  // 「設備詳情」「換新電腦」卡片的版面（手機是 stack；畫面在 parts/device-detail.mjs、parts/device-replace.mjs，行為仍在這個檔）
    const acctRowFp = d => (!d.self ? phoneFpMark(joined.value.byNode[d.key]) || null : null)
    const acctRowBlocked = d => Boolean(joined.value.byNode[d.key] && joined.value.byNode[d.key].blocked)
    const curKnown = computed(() => (acctCur.value ? joined.value.byNode[acctCur.value.key] ?? null : null))
    const showHiddenDevice = key => { devPrefs.deviceShown = showDevice(devPrefs.deviceShown, key) }
    // 細部頁：只有 page 是 detail 且那台還在列表裡才有（被移除或消失就退回列表）
    const acctTitle = computed(() => acctPageTitle(acctCur.value ? 'devices' : acctSw.tab))   // 標題跟著分頁（看某台細部時是「設備」）
    const acctHead = computed(() => acctHeadView(acctSw.tab, acctCur.value, DEVICE_TEXT.hiddenTag))   // 標題列：看某台細部時直接是「設備名＋狀態」，頁內不再重複（#1864）
    const acctCur = computed(() => (acctSw.page === 'detail' ? acctDevs.value.find(d => d.key === acctSw.node) ?? null : null))
    const acctCanRemove = computed(() => canRemoveRow(acctCur.value))
    const acctCanShowBack = computed(() => canShowBackRow(acctCur.value))   // 和電腦版同一個函式（#1829）
    // 設備活過來（又有在線視窗或未讀）就自動從永久移除名單解除
    watch([() => friends.value, () => devPrefs.deviceRemoved], () => { const next = pruneRemoved(devPrefs.deviceRemoved, friends.value, { selfNode: info.node }); if (next.length !== devPrefs.deviceRemoved.length) devPrefs.deviceRemoved = next }, { deep: true })
    const acctLabel = computed(() => acctCur.value?.label ?? '')
    const acctRep = computed(() => acctSw.reports[acctCur.value?.key] ?? null)
    const acctView = computed(() => acctSheetView(acctClaudeRemote(acctRep.value), acctSw.picked, Date.now(), { roster: acctRoster.value, friends: friends.value, nodeNames: nodeNames.value, selfNode: info.node }))
    const acctConfirm = computed(() => acctConfirmText(acctLabel.value, acctView.value.currentEmail, acctView.value.pickEmail))
    let acctToken = 0, acctEpoch = 0, acctRunSeq = 0   // acctToken：畫面還在不在（離開就換）；acctRunSeq：第幾個切換（送出新的才換）
    async function loadAcct(node, force = false) {
      if (!acctNeedsLoad(acctDevs.value.find(d => d.key === node))) return
      const old = acctSw.reports[node]
      if (!force && old && (old.loading || !old.msg)) return   // 讀過或正在讀就不重讀；上次失敗的再點一次會重試
      const epoch = acctEpoch
      acctSw.reports[node] = { loading: true, asnOnline: false, reportedAt: '', msg: '', list: [], failCount: old?.failCount ?? 0, ...(old?.countedAt ? { countedAt: old.countedAt } : {}) }
      try {
        const v = await acctTransport.acctList(node)
        if (epoch === acctEpoch) acctSw.reports[node] = acctReportEntry(old, { value: v })
      } catch (e) { console.info('[ASN] 帳號回報讀取失敗', node, String(e?.message ?? e)); if (epoch === acctEpoch) acctSw.reports[node] = acctReportEntry(old, { error: acctErrorText(e) }) }
    }
    // 進設備頁時預讀各台帳號回報（#930）：別台的帳號、能不能切換要用，雲端標示也靠它排除自己的機器（#2867）；一分鐘內再進就用上次讀到的，不重讀
    const acctPrefetch = createReportPrefetch({ read: node => acctTransport.acctList(node) })
    const acctPrefetched = {}
    async function prefetchReports() {
      const epoch = acctEpoch
      const put = (node, r) => { if (epoch === acctEpoch && (!acctSw.reports[node] || isFailedReport(acctSw.reports[node]))) acctSw.reports[node] = r }
      const nodes = acctDevs.value.filter(d => acctNeedsLoad(d)).map(d => d.key)
      await acctPrefetch(nodes, (node, v) => {
        const r = acctReportEntry(null, { value: v })
        acctPrefetched[node] = r
        put(node, r)
      })
      for (const [node, r] of Object.entries(acctPrefetched)) put(node, r)   // 一分鐘內沒重讀的（或只重讀了失敗的）：先前讀到的結果補上
    }
    // 別台帳號回報自動重讀（#2158，不加按鈕）：設備／帳號頁開著時每分鐘檢查一次，讀失敗超過 1 分鐘的、讀成功超過 5 分鐘的再讀；頁面關掉就停。
    // 進頁面那一刻的第一次讀取由上面的 prefetchReports 做（immediate: false）；同一台正在讀就不再發
    const acctReloading = new Set()
    async function reloadReports() {
      const epoch = acctEpoch
      const nodes = acctDevs.value.filter(d => acctNeedsLoad(d)).map(d => d.key)
      const due = reportsDue({ nodes, reports: acctSw.reports, now: Date.now(), failedOf: r => Boolean(r?.msg), isOnline: n => acctDevs.value.find(d => d.key === n)?.online !== false }).filter(n => !acctReloading.has(n))
      await Promise.all(due.map(async node => {
        acctReloading.add(node)
        try {
          const prev = acctSw.reports[node]
          let next
          try { next = acctReportEntry(prev, { value: await acctTransport.acctList(node) }) } catch (e) {
            console.info('[ASN] 帳號回報重讀失敗', node, String(e?.message ?? e))   // 原始錯誤只進 log，畫面用白話
            next = acctReportEntry(prev, { error: acctErrorText(e) })
          }
          if (epoch === acctEpoch) acctSw.reports[node] = next
        } finally { acctReloading.delete(node) }
      }))
      return due.length
    }
    const acctReportScheduler = createReportScheduler({ run: reloadReports, isOpen: () => fourthPage.value?.kind === 'acct' })
    watch(() => fourthPage.value?.kind === 'acct', open => { if (open) acctReportScheduler.start({ immediate: false }); else acctReportScheduler.stop() }, { immediate: true })
    // 從夥伴列表設備旁的「選項」或設定列表進來；開新夥伴第 2 步還沒送出時先問一句
    const openAcct = g => askBeforeLeave(acctPage(), () => void openAcctNow(g))
    async function openAcctNow(g) {
      if (nav.sheet) return
      acctEpoch++; acctToken++   // 重新打開：之前還在跑的讀取與切換不再更新這個畫面（切換的結果改用提示說）
      Object.assign(acctSw, { phase: 'pick', page: 'list', picked: '', view: null, reports: {}, tab: acctTabOf(g?.tab) })
      if (g?.tab === 'devices' || !g?.tab) { void loadKnown(); void replaceFlow.load() }
      // 從夥伴列表某台設備旁的「選項」進來：直接開那一台的細部頁（底下墊一層列表，返回鍵回列表）；從別處進來先看列表
      if (g?.node && acctDevs.value.some(d => d.key === g.node)) { acctSw.node = g.node; acctSw.page = 'detail' } else acctSw.node = ''
      if (!fourthNav.openPage(acctPage(acctSw.node))) return
      if (!lchData.loaded) void loadLaunchers()
      void loadRoster()
      void prefetchReports()
      if (acctSw.page === 'detail') void loadAcct(g.node)
    }
    function openAcctDevice(key) {
      if (pushAcctDetail(key)) return loadAcct(key)
    }
    // 開某一台的細部頁（底下墊一層列表）：細部那台不見了（畫面退回列表）又點另一台，取代那一層，不多留一筆。
    // 不在選擇階段（切換進行中）就什麼都不做、回 false；beforePush（選填）在記完要看哪一台之後、推頁之前跑
    function pushAcctDetail(key, beforePush) {
      if (acctSw.phase !== 'pick') return false
      const stale = !!fourthPage.value?.node
      acctSw.node = key; acctSw.picked = ''; acctSw.page = 'detail'
      beforePush?.()
      fourthNav.pushLayer(acctPage(key), { replace: stale })
      return true
    }
    // 設備列的「詳情」：同一層細部頁（名字、指紋、第一次見到、隱藏與移除、被擋下時的「重新認這台」）。帳號不在這裡，只在設定的「帳號」頁（#1860）；
    // 還是讀一次那台的回報：新電腦引導卡要靠它知道四家各裝了沒
    function openAcctInfo(key) {
      if (!pushAcctDetail(key, () => { reaccept.value = '' })) return
      void loadKnown()
      void loadAcct(key)
    }
    // 帳號分頁的「切換到某台」：開那台的細部頁、等它的帳號讀回來，再進確認畫面（現有的選帳號→確認→送出流程，不另做一套）
    const setAcctTab = t => { acctSw.tab = acctTabOf(t); if (acctSw.tab === 'devices') void replaceFlow.load() }
    // 能不能把帳號切到這一台：手機版的本機永遠不行（判斷只在 isSwitchTarget 一處）
    const acctCanSwitchTo = node => isSwitchTarget(acctDevs.value.find(d => d.key === node), info.node)
    const acctSwitchOn = async (node, email) => { if (!acctCanSwitchTo(node)) return; await openAcctDevice(node); startAcctSwitch(email) }
    // 帳號卡片的設備列（#2111 ②）：一台一列，列的狀態由共用的 accountDeviceRows 決定（電腦同一個函式；手機只有 Claude 能切換）；切換進行中的那台顯示「切換中…」
    const acctDevRows = (vendor, a) => accountDeviceRows(acctDevs.value, vendor, a?.account, a?.usedOn, { vendors: ['claude'], switchingNode: acctSw.phase === 'run' ? acctSw.node : switchBusyNode(acctRowSwitch, vendor, a?.account, acctDevs.value.map(d => d.key)) })
    // 登入失效（#1960）：和電腦同一組函式（account-roster.mjs）；「重新登入」開專屬抽屜（#2557，lib/account/relogin-drawer.mjs）
    const acctLoginLostOf = (vendor, a) => accountLoginLost(acctDevRows(vendor, a))
    const acctLoginNotices = computed(() => loginLostNotices(acctMy.value?.vendors ?? [], acctDevRows))
    // 還沒登入 Codex 的別台電腦（那台回報「可以從手機替它登入」）：帳號頁列出，按下去開確認（確認與進度在那台的詳情裡原位顯示）
    const acctLoginTargets = computed(() => acctDevs.value.filter(d => !d.self && !d.phone && d.online && d.cloud !== true)
      .flatMap(d => [...d.vendors, ...d.missing].filter(v => Object.hasOwn(LOGIN_VENDORS, v.key) && v.login?.kind === 'remote').map(v => ({ node: d.key, label: d.label, vendor: v.key }))))
    const acctLoginPress = t => { loginAsk(t.node, t.vendor); openAcctInfo(t.node) }
    const acctReloginPress = (b, account = '') => { if (b.state === 'relogin') openRelogin(b.node, account) }
    const acctCurLost = computed(() => deviceLoginLost(acctCur.value))
    // 按帳號卡設備列的「切換」（#2111 ③）：不跳框、不進確認頁，那一列顯示「切換中…」，結果在那一列下方原位顯示；成功後重讀帳號列表，卡片頂端與設備列一起變。
    // 流程與文字和電腦同一份（switch-result.mjs）；對方電腦預設仍會要使用者按「同意」才換
    const acctRowSwitch = reactive({})
    const acctRowTracker = createSwitchTracker({ state: acctRowSwitch, log: (...a) => console.info(...a) })
    const acctRowCurrent = (vendor, email, node) => {
      const acc = (acctMy.value?.vendors ?? []).find(x => x.key === vendor)?.accounts.find(x => String(x.account).trim().toLowerCase() === String(email).trim().toLowerCase())
      return accountDeviceRows(acctDevs.value, vendor, email, acc?.usedOn, { vendors: ['claude'] }).find(r => r.node === node)?.current === true
    }
    const acctDevPress = (b, a, vendor = 'claude') => {
      if (b.state !== 'switch' || !acctCanSwitchTo(b.node)) return
      const email = a.account
      void acctRowTracker.press({
        key: switchRowKey(vendor, email, b.node), label: b.label,
        run: async note => { const v = await runAcctSwitch(acctTransport, b.node, email, { onUpdate: u => note(u.note ?? '') }); return v.phase === 'done' ? { ok: true } : { ok: false, fail: v.fail } },
        reload: async () => { await loadRoster(); await loadAcct(b.node, true) },
        synced: () => acctRowCurrent(vendor, email, b.node),
      })
    }
    const acctRowResult = (vendor, a, node) => switchResultOf(acctRowSwitch, switchRowKey(vendor, a?.account, node))
    // 從手機替電腦安裝並登入 Claude Code（#650 F）：按鈕 → 確認 → 送出 → 每 5 秒查狀態 → 結果。真正的安裝在電腦上做，這裡只下指令與看狀態
    // 只管「安裝並登入」；重新登入走下面的專屬抽屜（#2557）
    const setupSt = reactive({ node: '', stage: 'idle', since: 0, saw: false, reached: false, fails: 0, lead: '', text: '', note: '', ok: false, msg: '' })
    let setupTimer = null
    const setupStop = () => { clearInterval(setupTimer); setupTimer = null }
    const setupReset = () => { setupStop(); Object.assign(setupSt, { node: '', stage: 'idle', since: 0, saw: false, reached: false, fails: 0, lead: '', text: '', note: '', ok: false, msg: '' }) }
    // 失敗的結果一定要看得到：用 role="alert" 顯示，並把設備卡捲到看得見的地方（結果在畫面外，本人會以為沒事）
    const setupShowFailure = () => { void Vue.nextTick(() => document.querySelector('.m-dv-setup .m-dv-prog')?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })) }
    const setupFinish = (text, ok, note = '') => {
      setupStop(); Object.assign(setupSt, { stage: 'done', ok, text, note }); if (!ok) setupShowFailure()
    }
    const setupAsk = node => { setupReset(); Object.assign(setupSt, { node, stage: 'confirm' }) }
    // 重新登入不走原位確認：帳號頁、設備細部頁、新電腦引導卡都開同一個抽屜（#2557）
    const reloginDrawer = createReloginDrawer({
      setupApi: mobileSetupApi, askApi: mobileAskApi, reactive, notify: notifyResult,
      openPage: url => openLoginPage(url, SECRET_TEXT.openFail),
      readClipboard: () => navigator.clipboard.readText(),
      onDone: node => { void loadRoster(); void loadAcct(node, true) },   // 帳號頁的「登入已失效」提示跟著消失（#1960）
    })
    // 抽屜佔一筆瀏覽記錄：系統返回鍵退掉那一筆＝按左下那一顆；抽屜自己關掉時把那一筆退掉
    const openRelogin = (node, account = '') => {
      if (nav.sheet) return
      void reloginDrawer.open(node, acctDevs.value.find(d => d.key === node)?.label || pqDeviceName(node) || node, account)
      go({ tab: nav.tab, sheet: 'relogin' })
    }
    watch(() => nav.sheet, s => { if (s !== 'relogin') void reloginDrawer.dismiss() })
    watch(() => reloginDrawer.state.active, on => { if (!on && nav.sheet === 'relogin') history.back() })
    const setupNo = () => { if (setupSt.stage === 'confirm') setupReset() }
    const setupPoll = async () => {
      const node = setupSt.node
      if (!node || setupSt.stage !== 'waiting') return
      let res = { ok: true, st: null }
      try { res = { ok: true, st: setupStateOf((await mobileSetupApi.remoteStatus())?.nodes, node) } } catch { res = { ok: false } }   // 查不到先下一輪再查；連續 3 次就告訴本人
      if (setupSt.node !== node || setupSt.stage !== 'waiting') return
      const { next, view: v } = setupStep({ since: setupSt.since, saw: setupSt.saw, reached: setupSt.reached, fails: setupSt.fails }, res, Date.now())
      Object.assign(setupSt, { saw: next.saw, reached: next.reached, fails: next.fails })
      if (!v) return
      if (v.done) return setupFinish(v.text, v.ok, v.note)
      Object.assign(setupSt, { text: v.text, note: v.note, ok: v.ok })
    }
    const setupYes = async () => {
      if (setupSt.stage !== 'confirm') return
      const node = setupSt.node
      setupSt.stage = 'sending'; setupSt.msg = ''; setupSt.text = SETUP_TEXT.sending
      let sent = null
      try {
        sent = await mobileSetupApi.remoteRequest(node, false)
      } catch (e) {
        if (setupSt.node !== node) return
        return setupFinish(setupErrorText(e), false)
      }
      if (setupSt.node !== node) return
      Object.assign(setupSt, { stage: 'waiting', since: Date.now(), text: SETUP_TEXT.pending, lead: setupLeadOf(sent) })
      setupTimer = setInterval(() => void setupPoll(), SETUP_POLL_MS)
      void setupPoll()
    }
    const setupClose = () => setupReset()
    // ---------- 新手引導卡（#1605）：看某台自己的電腦（設備細部頁），它一個視窗也沒有時，列出四家各一個動作 ----------
    // 狀態用設備卡已經算好的（vendors／missing 的 state、action、login、relogin），規則與電腦版同一份（lib/device/new-computer-guide.mjs）；手機沒辦法叫那台電腦重新偵測，所以沒有「重新檢查」
    const { guideHidden, setGuideHidden } = useGuideHidden(ref)
    const guideHint = ref({ key: '', text: '' })
    const guideNode = computed(() => {
      const d = acctCur.value
      return d && !d.self && !d.phone && d.cloud !== true && d.online ? d : null
    })
    const guideCtx = () => ({ conn: conn.value, rosterLoaded: true, query: '', localWindows: guideNode.value ? activeFriends(friends.value).filter(f => f.node === guideNode.value.key && !isNoticeFriend(f) && !isMergedAway(f)).length : 1, hidden: guideHidden.value })
    const guideStates = computed(() => {
      const d = guideNode.value
      if (!d) return {}
      const all = [...d.vendors, ...d.missing]
      const st = k => all.find(v => v.key === k)?.state ?? null
      const known = s => s && s !== STATE.NO_REPORT && s !== STATE.UNKNOWN_INSTALL
      // Gemini 不在「主要幾家」裡：有它的設備項目就是裝了；沒有就看另外三家的狀態查到了沒，查到了才說沒裝
      const gemini = d.vendors.find(v => v.key === 'gemini') ? STATE.INSTALLED_LOGGED_OUT : (['claude', 'codex', 'grok'].every(k => known(st(k))) ? STATE.NOT_INSTALLED : null)
      return { claude: st('claude'), codex: st('codex'), gemini, grok: st('grok') }
    })
    const guideRowList = computed(() => {
      const d = guideNode.value
      if (!d) return []
      const all = [...d.vendors, ...d.missing]
      const by = k => all.find(v => v.key === k)
      const remote = { install: {}, login: {} }
      for (const k of ['claude', 'codex', 'grok']) { remote.install[k] = by(k)?.action?.kind === 'remote'; remote.login[k] = by(k)?.login?.kind === 'remote' || by(k)?.relogin?.kind === 'remote' }
      return guideRows({ states: guideStates.value, isSelf: false, remote })
    })
    const guideOn = computed(() => guideNode.value !== null && guideVisible(guideCtx()))
    const guideReshow = computed(() => guideNode.value !== null && guideReshowVisible(guideCtx()))
    const guideHintView = computed(() => {
      if (guideHint.value.text) return guideHint.value
      // 要求安裝被拒、過期、沒人接手：說到那台電腦的哪裡打開開關
      if (setupSt.node === guideNode.value?.key && setupSt.stage === 'done' && !setupSt.ok) return { key: 'claude', text: GUIDE_TEXT.installSwitch }
      return null
    })
    // 官網：交給系統瀏覽器（open_link 只放行 http／https）；只開引導卡列出的四個網址
    const guideSite = site => { if (GUIDE_VENDORS.some(v => v.url === site?.url)) openLink(site.url)?.catch(e => console.info('[ASN] 開啟官網失敗', String(e?.message ?? e))) }
    async function guideAct(row) {
      const d = guideNode.value
      if (!d || !row) return
      guideHint.value = { key: '', text: '' }
      if (row.action === 'open') {
        // 先看那台能不能開；不能就說原因（沒開放時，原因裡就有「允許我的其他設備替這台開新視窗」要去哪裡勾）
        if (!lchData.loaded) await loadLaunchers()
        const elig = launchEligibility(d.key, lchCtx.value)
        if (!elig.ok) { guideHint.value = { key: row.key, text: elig.reason }; return }
        openLaunch(d.key, row.key)
        return
      }
      if (row.action === 'login') {
        if (row.key === 'claude') openRelogin(d.key)
        else if (row.key === 'codex') loginAsk(d.key, 'codex')
        return
      }
      if (row.action === 'install') setupAsk(d.key)
    }
    // 從手機替電腦登入裝置碼型 CLI（#933 PR-5b，先做 Codex）：按鈕 → 確認 → 送出（這支手機的設備金鑰簽）→ 每 3 秒取一次 →
    // 拿到就顯示「給哪台、哪一家」、開啟登入頁、代碼與倒數（不給複製）→ 之後照狀態顯示結果。網址與代碼只在顯示階段放在這裡，離開、進背景、到期就清
    const loginSt = reactive({ node: '', vendor: '', stage: 'idle', rid: '', text: '', ok: false, url: '', code: '', exp: 0, name: '', left: 0, openErr: '' })
    let loginTimer = null
    // 停止這一輪：連 Rust 那邊記著的一次性私鑰也丟掉（離開、進背景、到期、出錯、按關閉都走這裡）
    const loginStop = () => { clearInterval(loginTimer); loginTimer = null; if (loginSt.rid) void mobileSetupApi.deviceCancel(loginSt.rid).catch(() => { /* 出口已留警告記錄；這輪已停，私鑰最後由 Rust 端過期清掉 */ }) }
    const loginWipe = () => { Object.assign(loginSt, { url: '', code: '', exp: 0, left: 0 }) }
    // 「開啟登入頁」：交給系統開（手機的 WebView 不認 target=_blank）；開不了就講白話、按鈕留著可再按
    const loginOpenPage = async () => {
      const url = loginSt.url
      if (!url) return
      loginSt.openErr = ''
      loginSt.openErr = await openLoginPage(url, LOGIN_TEXT.openFail)
    }
    const loginReset = () => { loginStop(); loginWipe(); Object.assign(loginSt, { node: '', vendor: '', stage: 'idle', rid: '', text: '', ok: false, name: '', openErr: '' }) }
    const loginEnd = (text, good = false) => { loginStop(); loginWipe(); Object.assign(loginSt, { stage: 'done', text, ok: good }) }
    const loginAsk = (node, vendor) => { if (!Object.hasOwn(LOGIN_VENDORS, vendor)) return; loginReset(); Object.assign(loginSt, { node, vendor, stage: 'confirm' }) }
    const loginNo = () => { if (loginSt.stage === 'confirm') loginReset() }
    const loginTick = async () => {
      const { node, rid } = loginSt
      if (loginSt.stage === 'show') {
        loginSt.left = secondsLeft(loginSt.exp)
        if (!loginSt.left) return loginEnd(LOGIN_TEXT.expired)
        // 代碼顯示中：看那台電腦回報的結果（不再取代碼）
        let st = null
        try { st = setupStateOf((await mobileSetupApi.remoteStatus())?.nodes, node) } catch { return /* 出口已留警告記錄，這一輪先略過 */ }
        if (loginSt.node !== node || loginSt.stage !== 'show') return
        if (st && (st.state === 'done' || st.state === 'failed')) loginEnd(st.detail || (st.state === 'done' ? LOGIN_TEXT.doneOk : LOGIN_TEXT.failed), st.state === 'done')
        return
      }
      if (loginSt.stage !== 'waiting' || !rid) return
      let r = null
      try { r = await mobileSetupApi.deviceFetch(rid) } catch { return }   // 查不到這一輪就下一輪再查
      if (loginSt.rid !== rid || loginSt.stage !== 'waiting') return
      const v = fetchView(r, loginSt.vendor)
      if (v.stage === 'show') { Object.assign(loginSt, { stage: 'show', url: v.url, code: v.code, exp: v.exp, name: v.name, left: secondsLeft(v.exp), openErr: '' }); return }
      if (v.stage === 'done') return loginEnd(v.text, v.ok)
      loginSt.text = v.text
    }
    const loginYes = async () => {
      if (loginSt.stage !== 'confirm') return
      const { node, vendor } = loginSt
      Object.assign(loginSt, { stage: 'sending', text: LOGIN_TEXT.sending })
      let r = null
      try { r = await mobileSetupApi.deviceRequest(node, vendor) } catch (e) { if (loginSt.node === node) loginEnd(loginErrorText(e)); return }
      if (loginSt.node !== node) return
      const v = requestView(r)
      if (v.stage === 'done') return loginEnd(v.text)
      Object.assign(loginSt, { stage: 'waiting', rid: v.rid, text: v.text })
      loginTimer = setInterval(() => void loginTick(), LOGIN_POLL_MS)
      void loginTick()
    }
    const loginClose = () => loginReset()
    // App 進背景：顯示中的代碼清掉，結束這一輪
    document.addEventListener('visibilitychange', () => { if (document.hidden && loginSt.stage === 'show') loginEnd(LOGIN_TEXT.expired) })
    // 返回：細部頁回列表＝退一筆記錄（細部是內頁的一層；退回列表時 acctSw 由下面的監看整理）。細部頁頂端的「‹ 返回」、標題列返回鍵、系統返回鍵都一樣
    const acctBackToList = () => back()
    // 內頁換了：設備與帳號的列表／細部跟著記錄走；離開設備與帳號就讓還在跑的讀取與切換不再更新畫面
    watch(fourthPage, (p, old) => {
      if (p?.kind !== 'acct') { if (old?.kind === 'acct') { acctToken++; acctEpoch++; setupReset(); loginReset() } return }
      if (p.node) { acctSw.node = p.node; acctSw.page = 'detail'; return }
      if (old?.kind === 'acct' && old.node) acctToken++   // 細部退回列表：進行中的切換不再更新畫面
      Object.assign(acctSw, { phase: 'pick', page: 'list', node: '', picked: '' })
    })
    // 離開或重進詳情：清掉詳情裡開確認留下的失敗提示（成功時 scanPeer／choosePeer 已清）、收掉沒送出的改名
    watch(() => acctSw.page === 'detail', (now, was) => { if (now !== was) { if (vp.noteOwn) { vp.note = ''; vp.noteOwn = false }; kp.error = ''; if (!dn.busy) Object.assign(dn, { node: '', text: '', err: '' }) } })
    // 被隱藏的設備：顯示回名單／永久移除（要先看過二次確認）／恢復
    const acctShowBack = () => { if (acctCur.value) showHiddenDevice(acctCur.value.key) }
    const acctAskRemove = () => { if (acctSw.phase === 'pick' && acctCanRemove.value) acctSw.phase = 'rm' }
    const acctRemoveText = computed(() => DEVICE_TEXT.confirmRemove(acctCur.value?.identity?.title))
    function acctRemoveNow() {
      if (acctSw.phase !== 'rm' || !acctCanRemove.value) return
      devPrefs.deviceRemoved = removeDevice(devPrefs.deviceRemoved, acctCur.value.key, { selfNode: info.node })
      acctBackToList()
    }
    const acctRestore = key => { devPrefs.deviceRemoved = restoreDevice(devPrefs.deviceRemoved, key) }
    // 排序：每列左邊有「排序把手」，只有按住把手才會拖（把手 touch-action:none），其餘地方照常捲動、點一下進細部頁；把手聚焦後也能用上下鍵移動
    const acctDrag = reactive({ key: '', over: '', after: false })
    // 每列右邊直接一顆「詳情」，不再點一列才展開按鈕（#1860）
    const acctOrderKeys = () => acctAllDevs.value.map(d => d.key)
    const acctVisibleKeys = () => acctDevs.value.map(d => d.key)
    function acctMove(key, dir) { devPrefs.deviceOrder = moveDevice(acctOrderKeys(), key, dir, { selfNode: info.node, visible: acctVisibleKeys() }) }
    function gripDown(key, e) {
      if (key === info.node || acctSw.phase !== 'pick') return
      e.currentTarget?.setPointerCapture?.(e.pointerId)
      acctDrag.key = key; acctDrag.over = ''; acctDrag.after = false
    }
    function gripMove(e) {
      if (!acctDrag.key) return
      const rows = [...document.querySelectorAll('.m-dv-row')].map(el => { const r = el.getBoundingClientRect(); return { key: el.dataset.dev, top: r.top, height: r.height } })
      const s = dropSlot(rows, e.clientY)
      acctDrag.over = s.target; acctDrag.after = s.after
    }
    function gripUp() {
      if (acctDrag.key && acctDrag.over) devPrefs.deviceOrder = reorderDevice(acctOrderKeys(), acctDrag.key, acctDrag.over, acctDrag.after, { selfNode: info.node })
      Object.assign(acctDrag, { key: '', over: '', after: false })
    }
    const gripKey = (key, e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); acctMove(key, e.key === 'ArrowUp' ? -1 : 1) } }
    // 點某個帳號的「切換」＝選好它並進確認畫面（要先看過確認才能送出）
    function startAcctSwitch(email) {
      if (acctSw.phase !== 'pick' || !acctCanSwitchTo(acctCur.value?.key)) return
      acctSw.picked = email
      if (acctView.value.canPick && acctView.value.pickEmail) acctSw.phase = 'confirm'
      else acctSw.picked = ''
    }
    const acctBackToPick = () => { acctSw.phase = 'pick'; acctSw.picked = '' }
    async function submitAcct() {
      if (acctSw.phase !== 'confirm' || !acctView.value.pickEmail || !acctCanSwitchTo(acctCur.value?.key)) return   // 一定要先看過確認畫面才送；不能切到這支手機自己
      const token = ++acctToken, run = ++acctRunSeq, email = acctView.value.pickEmail, node = acctCur.value.key, label = acctCur.value.label
      acctSw.phase = 'run'
      // 離開進行中的畫面（退回列表、離開設備與帳號）後：指令照樣送出、照樣等結果，只是不再更新畫面；送出另一個切換才停止等這一個
      const v = await runAcctSwitch(acctTransport, node, email, { onUpdate: viewUpdater(acctSw, token, () => acctToken), cancelled: () => run !== acctRunSeq })
      // 結果出來時使用者已經不在那個畫面（離開了，或切到別的分頁）：跳一句提示；還在畫面上就照原本在畫面上顯示
      if (run === acctRunSeq && (token !== acctToken || nav.tab !== PAGE_TAB)) showResult(v.phase === 'done' ? 'ok' : 'fail', acctResultToast(v, { label, email }))
    }
    const bindLate = v => { ({ pqDeviceName = pqDeviceName } = v) }
    return {
      acctRoster, acctKeys, acctSw, acctMy, acctAllDevs, acctDevs, joined, removedBlock, acctRowLine, deviceListLayout,
      peerBlockedLayout, deviceDetailLayout, acctRowFp, acctRowBlocked, curKnown, acctTitle, acctHead,
      acctCur, acctCanRemove, acctCanShowBack, acctRep, acctView, acctConfirm, openAcct, openAcctDevice,
      openAcctInfo, setAcctTab, acctCanSwitchTo, acctSwitchOn, acctDevRows, acctLoginLostOf,
      acctLoginNotices, acctLoginTargets, acctLoginPress, acctReloginPress, acctCurLost, acctDevPress,
      acctRowResult, setupSt, setupAsk, reloginDrawer, setupNo, setupYes, setupClose, guideNode,
      guideRowList, guideOn, guideReshow, guideHintView, setGuideHidden, guideSite, guideAct, loginSt,
      loginOpenPage, loginAsk, loginNo, loginYes, loginClose, acctBackToList, acctShowBack, acctAskRemove,
      acctRemoveText, acctRemoveNow, acctRestore, acctDrag, acctMove, gripDown, gripMove, gripUp, gripKey,
      startAcctSwitch, acctBackToPick, submitAcct, bindLate
    }
}
