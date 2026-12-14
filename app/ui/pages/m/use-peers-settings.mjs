// use-peers-settings：手機版主程式（ui/pages/m/m.js）setup() 本體的第 2 段（#2479 清債，只搬不改）。
// 原本在 m.js 第 402～708 行；順序不變，前面段落宣告的名字由參數傳進來，後面段落用到的名字從回傳值拿。
// 這段的函式執行時才會用到、但在後面段落才宣告的名字，原本同在一個 setup 裡；這裡先宣告成 let，主檔在那些名字宣告完之後呼叫 bindLate 補上。
import { capsAndroid } from '../../shells/caps-android.mjs'
import { ATTRS_ANDROID } from '../../shells/platform-attrs.mjs'
import { setNodePlatforms } from '../../lib/device/node-platform.mjs'
import {
  buildLaunchRequest, initialLaunch, launchChoices, launchDevices, launchEligibility,
  launchErrorText, launchFormError, launchPickError, launchPiChoice, launchVendorCards, machinesByNode,
  launchInProgress, remotePi
} from '../../lib/mobile/mobile-launch.mjs'
import { launchChips, launchStage } from '../../lib/launch/launch-stage.mjs'
import { autoRunFor, loggedOutFromStates, vendorStatesOf } from '../../lib/launch/auto-run.mjs'
import { showResult } from '../../lib/core/ui-kit.mjs'
import { createModelLoader, viewsSetter } from '../../lib/launch/local-models.mjs'
import { launchModelView, pickedModel, remoteLaunchModelChoice } from '../../lib/launch/remote-launch-models.mjs'
import { defaultPartnerName } from '../../lib/partner/partner.mjs'
import { noticeGoRows } from '../../lib/notice/notice.mjs'
import { chatStateIn } from '../../lib/notice/ask-box.mjs'
import { claudeLoginLostEither, claudeQuotaOutFromRoster, rosterAccountCount } from '../../lib/account/account-roster.mjs'
import { createReplaceFlow, newReplaceState, syncAfterReplace } from '../../lib/device/device-replace.mjs'
import {
  authApi, cloudApi, deviceReplaceApi, makeFpShowApi, openLink
} from '../../lib/core/tauri.mjs'
import { transportsFor } from '../../shells/transports.mjs'
const { site: siteApi, launch: mobileLaunchApi } = transportsFor(capsAndroid)   // 啟動夥伴：依能力表挑傳輸（#3185）
import { deviceNameError, unnamedLabelOf } from '../../lib/device/device-known.mjs'
import {
  TEXT as KNOWN_TEXT, errorText as knownErrorText, knownPeers,
  needsConfirm as knownNeedsConfirm, peerOf as knownPeerOf
} from '../../lib/mobile/mobile-known-peers.mjs'
import { renameErrorText } from '../../lib/notice/plain-errors.mjs'
import { FP_SHOW_POLL_MS, createFpShowFlow, newFpShowState } from '../../lib/device/fp-show.mjs'
import { CLOUD_KEY_KEEP_MS, CLOUD_LEAVE_TEXT, createMobileCloud } from '../../lib/mobile/mobile-cloud.mjs'
import { startCloudPoll } from '../../lib/account/cloud-invite.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import { buildLogView } from '../../lib/update/changelog.mjs'
import { openPlayStore, playUpdateView } from '../../lib/update/play-update.mjs'
import {
  createReleasesRefresher, initialReleases, loadReleases, releasesNote, releasesStale, stampReleases
} from '../../lib/update/releases.mjs'
import { ABOUT_LOG_VIEWER, aboutView, isAboutUrl } from '../../lib/update/about-info.mjs'
import { notifyItems } from '../../parts/notify-panel.mjs'
import { voiceItems } from '../../parts/voice-panel.mjs'
import { normalizeVoicePrefs } from '../../lib/mobile/mobile.mjs'
import { lookItems } from '../../parts/look-panel.mjs'
import { LOOK_CUSTOM, MOBILE_FIXED_LOOK } from '../../lib/settings/look-info.mjs'
import { PLAY_ITEMS } from '../../parts/update-panel.mjs'
import { phoneGuide, phoneGuideList } from '../../lib/mobile/mobile-guides.mjs'
import { ACCT_SETTING_KEYS, mobileSettingRows, mobileSettingTitle } from '../../lib/mobile/mobile-settings.mjs'
import { ADVANCED_KEY, ADVANCED_TEXT, advancedKey, advancedVendorOf } from '../../lib/settings/advanced.mjs'
import { selfSeed } from '../../lib/avatar/avatar.mjs'
import { setAvatarStyle } from '../../lib/avatar/avatar-style.mjs'
import { AVATAR_STYLE_PAGE, sampleSeeds } from '../../lib/avatar/avatar-styles.mjs'
import {
  PAGE_TAB, FOURTH_KEEP_MS, LEAVE_ASK_TEXT, fourthExpired, guidePage, launchPage, needsLeaveAsk,
  settingPage
} from '../../lib/mobile/mobile-fourth.mjs'
import { createLeaveAsk } from '../../lib/mobile/mobile-nav.mjs'
import { followSelfRename } from '../../lib/device/device-rename.mjs'
import {
  setFgListener, info, nav, fourthSt, fourthNav, me, prefs, friends, nodeOrder, nodeNames, nodeCloudOnline, devPrefs,
  notifyResult, core, setKeyBackGuard, go, goTab, fourthKeepMs, setFourthKeepMs, setCheckFourth, releasesHook, readVoices
} from './boot.mjs'

const { reactive, ref, computed, watch } = Vue

export function usePeersSettings({ playNewVersion, noticeLog, fourthPage, openChat }) {
    let acctMy, acctAllDevs, acctDevs, acctRoster, openAcct, selfHasUpload, acct, myName
    // ---------- 使用指引：設定分頁的一個項目，點進去是暫佔第四格的內頁（先列篇目，再看內文），內容沿用電腦版的篇目 ----------
    const guides = phoneGuideList()
    const guideOpen = computed(() => (fourthPage.value?.kind === 'guide' ? phoneGuide(fourthPage.value.guide) : null))
    // 設定分頁＝分類列表（每列一行目前值），點一列在設定分頁上打開該項的內頁（左上返回回設定）
    // ---------- 認得的電腦：看電腦畫面時確認指紋（頂端條＋底部浮層）、設備頁（每台的詳情、舊設備紀錄）確認與忘記。確認、忘記前都先過本人確認（生物辨識或螢幕鎖） ----------
    const kp = reactive({ list: [], loaded: false, error: '', listError: '', busy: false })   // listError＝清單讀不到（只有 loadKnown 改，換頁不清）；error 另外混著忘記失敗
    const loadKnown = async () => {
      try { kp.list = await knownPeers.list(); kp.loaded = true; kp.error = kp.listError = '' } catch (e) { console.info('[ASN] 認得的電腦讀不到', String(e?.message ?? e)); kp.error = kp.listError = knownErrorText(e) }
    }
    const forgetKnown = async node => {
      if (kp.busy) return
      kp.busy = true; kp.error = ''
      try { await knownPeers.forget(node); await loadKnown() } catch (e) { console.info('[ASN] 忘記這台沒成功', String(e?.message ?? e)); kp.error = knownErrorText(e) } finally { kp.busy = false }
    }
    // 「重新認這台」（#1860）：只有被擋下的那台出現。按下去先在原位問（寫明會發生什麼），確認才走原本「忘記」的流程（先過本人確認，再清掉記住的指紋）
    const reaccept = ref('')
    const reacceptAsk = node => { if (!kp.busy) reaccept.value = node }
    const reacceptNo = () => { reaccept.value = '' }
    const reacceptYes = async () => { const node = reaccept.value; reaccept.value = ''; if (node) await forgetKnown(node) }
    // 改名（這支手機自己、電腦、別的手機、雲端代理都一樣）：名字存在後台，所有設備都顯示；規則與送出都在 Rust（帳號簽章）。
    // 輸入框的內容只當文字；成功後重讀名單（名字跟著變）與認得的電腦；失敗顯示後台回的中文說明
    const dn = reactive({ node: '', text: '', busy: false, err: '' })
    const dnBad = computed(() => deviceNameError(dn.text))
    const dnHint = computed(() => (dn.text.trim() === '' ? '' : dnBad.value))   // 還沒打字時不先罵人
    const devRenameStart = d => { if (dn.busy || !d?.key) return; Object.assign(dn, { node: d.key, text: d.named ? (d.label ?? '') : '', err: '' }) }
    const devRenameCancel = () => { if (dn.busy) return; Object.assign(dn, { node: '', text: '', err: '' }) }
    const devRenameSave = async () => {
      const node = dn.node
      if (!node || dn.busy || deviceNameError(dn.text)) return
      dn.busy = true; dn.err = ''
      try {
        const r = await knownPeers.rename(node, dn.text)
        if (!r) { dn.err = KNOWN_TEXT.failed; return }   // 沒拿到成功的回覆：編輯框留著、顯示失敗，不讓人以為改好了
        Object.assign(dn, { node: '', text: '', err: '' })
        if (node === info.node) followSelfRename({ info, core, me }, { name: r.name, self_renamed: r.selfRenamed === true, window_name: r.windowName, window_rename_failed: r.windowRenameFailed }, notifyResult)   // 改的是這支手機：本機視窗名 Rust 也換了，畫面就地跟上
        await Promise.allSettled([core.refreshRoster(), loadKnown()])
      } catch (e) { console.info('[ASN] 改名沒成功', String(e?.message ?? e)); dn.err = renameErrorText(e) } finally { dn.busy = false }
    }
    // 正在看的那台電腦：開始看時 Rust 回它的指紋與有沒有確認；結束或切回訊息就清掉
    const vp = reactive({ cur: null, method: false, sheet: false, busy: false, error: '', ch: null, note: '', sheetName: '', noteOwn: false })
    // 從設定頁開確認畫面時暫存原本正在看的那台（{ cur }）；確認畫面全部收掉後由下面的 watch 統一還原。開始／結束看電腦（vpReset）就作廢
    let vpPrev = null
    // vp.noteOwn＝vp.note 是不是設定頁開的確認留下的：只在設定頁顯示、只在離開／重進設定頁時清；終端提示條那邊不顯示這種提示也不碰
    const vpReset = () => { vpPrev = null; vp.noteOwn = false; vp.cur = null; vp.method = false; vp.sheet = false; vp.busy = false; vp.error = ''; vp.ch = null; vp.note = ''; vp.sheetName = '' }
    const onRemoteStarted = r => { vpReset(); vp.cur = knownPeerOf(r, r?.machine) }
    const onRemoteEnded = () => vpReset()
    const peerStrip = computed(() => knownNeedsConfirm(vp.cur))
    // 按「確認指紋」：向 Rust 要四選一的題目（答案只在 Rust），題目出來才開浮層
    const openPeerSheet = async () => {
      const cur = vp.cur
      if (!cur || vp.busy) return
      vp.busy = true; vp.error = ''; vp.note = ''
      try {
        const ch = await knownPeers.challenge(cur)
        if (!ch) vp.note = KNOWN_TEXT.notReady
        else if (ch.state === 'locked') vp.note = KNOWN_TEXT.locked(ch.minutes)
        else if (ch.state === 'blocked') vp.note = KNOWN_TEXT.blocked
        else { vp.ch = ch; vp.sheetName = ch.localName === null ? cur.name : (ch.localName || unnamedLabelOf(cur.node)); vp.sheet = true }
      } catch (e) { console.info('[ASN] 出指紋題目沒成功', String(e?.message ?? e)); vp.note = knownErrorText(e) } finally { vp.busy = false }
    }
    // 「確認指紋」先選方法：用相機掃電腦上的 QR code（預設），或改用選的（四選一）。掃到的字只在外殼與 Rust 之間，這裡只拿得到結果的狀態字
    const openMethodSheet = () => { if (!vp.cur || vp.busy) return; vp.noteOwn = false; vp.note = ''; vp.error = ''; vp.method = true }
    // 確認成功：目前對象與（設定頁確認時暫存的）原本對象若是同一台，兩邊都標已確認，還原後提示條才不會又跳出來
    const markConfirmed = cur => { if (vp.cur === cur) vp.cur = { ...cur, confirmed: true }; if (vpPrev?.cur?.node === cur.node) vpPrev = { cur: { ...vpPrev.cur, confirmed: true } } }
    const closeMethodSheet = () => { vp.method = false }
    // 設備「詳情」裡的「確認」：把那台當成正在看的電腦，開同一個選方法浮層（之後的掃描、四選一、本人確認全走上面同一條路）
    const confirmKnown = p => { if (!p?.node || p.confirmed || vp.busy) return; const prev = vpPrev ?? { cur: vp.cur }; vpReset(); vpPrev = prev; vp.cur = knownPeerOf({ node: p.node, confirmed: false }, p.label); openMethodSheet(); vp.noteOwn = true }
    // 選方法、四選一、掃描都收掉且沒在忙（成功、取消、失敗、掃描結束都會走到這）→ 把目前對象還原成設定頁開啟前的那台；終端提示條開的沒有暫存，不動
    watch(() => !vp.method && !vp.sheet && !vp.busy, idle => { if (idle && vpPrev) { vp.cur = vpPrev.cur; vpPrev = null } })
    const methodPickInstead = async () => { vp.method = false; await openPeerSheet() }
    const SCAN_NOTES = { mismatch: KNOWN_TEXT.scanMismatch, bad_qr: KNOWN_TEXT.scanBad, blocked: KNOWN_TEXT.blocked, locked: KNOWN_TEXT.lockedNow, not_ready: KNOWN_TEXT.notReady }
    const scanPeer = async () => {
      const cur = vp.cur
      if (!cur || vp.busy) return
      vp.busy = true; vp.error = ''; vp.note = ''
      let r = 'cancel'
      try { r = await knownPeers.scan(cur.node) } catch (e) { console.info('[ASN] 掃 QR code 核對指紋沒成功', String(e?.message ?? e)); vp.method = false; vp.note = knownErrorText(e) } finally { vp.busy = false }
      if (r === 'cancel') return   // 本人取消：留在選方法的畫面，可以再選
      vp.method = false
      if (r === 'done') { markConfirmed(cur); vp.note = ''; void loadKnown(); return }
      if (r === 'no_camera') {
        // 沒有相機或沒給權限：直接改用選的，並在選的畫面上說明
        await openPeerSheet()
        if (vp.sheet) vp.error = KNOWN_TEXT.scanNoCamera
        else if (!vp.note) vp.note = KNOWN_TEXT.scanNoCamera
        return
      }
      vp.note = SCAN_NOTES[r] ?? ''
    }
    // #1863：選「用相機掃電腦上的 QR Code」之後，先請那台電腦自動跳出 QR Code（流程與字在 fp-show.mjs，電腦跳出的視窗共用同一份字）。
    // 那台的 ASN 不在線就不送、直接說沒有回應；跳出來了才換成「出現了」，本人按鈕開相機（接回上面的 scanPeer）。
    // 掃完、取消、離開這個畫面（選方法的浮層收掉、換了一台）一律請電腦收掉視窗（fpShow.finish 會呼叫 fp_show_end，同一筆只送一次）
    const fs = reactive(newFpShowState())
    const fpShow = createFpShowFlow({ state: fs, api: makeFpShowApi(), log: (...a) => console.info(...a) })
    let fsTimer = 0
    const fsStopTimer = () => { clearInterval(fsTimer); fsTimer = 0 }
    const fpShowStart = async () => {
      const cur = vp.cur
      if (!cur || vp.busy) return
      fsStopTimer()
      await fpShow.start(cur.node, core?.asn?.[cur.node])
      if (fs.phase === 'wait') fsTimer = setInterval(() => { void fpShow.tick().then(() => { if (fs.phase !== 'wait') fsStopTimer() }) }, FP_SHOW_POLL_MS)
    }
    // 重試：先重讀名單（那台可能剛打開 ASN），再從頭來
    const fpShowRetry = async () => {
      try { await core?.refreshRoster() } catch (e) { console.info('[ASN] 重讀名單失敗，照舊重試', String(e?.message ?? e)) }
      await fpShowStart()
    }
    const fpShowEnd = () => { fsStopTimer(); void fpShow.finish() }
    const fpShowScan = async () => { await scanPeer(); fpShowEnd() }
    watch(() => (vp.method && vp.cur ? vp.cur.node : ''), (node, old) => { if (old && node !== old && fs.phase !== 'idle') fpShowEnd() })
    window.addEventListener('pagehide', () => { if (fs.phase !== 'idle') fpShowEnd() })
    const closePeerSheet = () => { vp.sheet = false; vp.ch = null; vp.sheetName = '' }
    const PEER_NOTES = { wrong: KNOWN_TEXT.wrong, none: KNOWN_TEXT.noneMatch, locked: KNOWN_TEXT.lockedNow, blocked: KNOWN_TEXT.blocked, expired: KNOWN_TEXT.expired, not_ready: KNOWN_TEXT.notReady }
    // 選一個（-1＝都不一樣）：Rust 判斷；選對才過本人確認再記住。結果都收掉浮層，需要說的話放在條下面
    const choosePeer = async index => {
      const cur = vp.cur, ch = vp.ch
      if (!cur || !ch || vp.busy) return
      vp.busy = true; vp.error = ''
      try {
        const r = await knownPeers.pick(ch.id, index, cur.node)
        closePeerSheet()
        if (r === 'done') { markConfirmed(cur); vp.note = ''; void loadKnown() }
        else vp.note = PEER_NOTES[r] ?? ''
      } catch (e) { console.info('[ASN] 確認指紋沒成功', String(e?.message ?? e)); closePeerSheet(); vp.note = knownErrorText(e) } finally { vp.busy = false }
    }
    const peerSheetTitle = computed(() => (vp.cur ? KNOWN_TEXT.sheetTitle(vp.sheetName || vp.cur.name) : ''))
    const peerSheetBody = KNOWN_TEXT.sheetBody
    void loadKnown()
    // 新設備第一次連上時「是不是取代舊的」卡片（#1860 H；電腦同一份流程 lib/device/device-replace.mjs）。取代後把後台回寫的「已移除」當成拉到的新版併入，不是本機改完再推
    const replaceSt = reactive(newReplaceState())
    const replaceFlow = createReplaceFlow({
      state: replaceSt, api: deviceReplaceApi, log: (...a) => console.info(...a),
      beforeReplace: () => devSync.flush(),
      afterReplace: () => syncAfterReplace({ getPrefs: authApi.getDevicePrefs, devSync, refreshRoster: () => core.refreshRoster(), log: (...a) => console.info(...a) }),
    })
    const replaceCards = computed(() => replaceFlow.view())
    const replacePick = (node, old) => replaceFlow.choose(node, old)
    const replaceDo = (node, old) => void replaceFlow.replace(node, old)
    const replaceKeep = node => void replaceFlow.dismiss(node)
    void replaceFlow.load()
    // 通知上的「查看設備」（#1860 H；去哪由 notice.mjs 的 noticeGoOf 決定，電腦同一份規則）：
    // 每一則新設備通知各自一列（標題＋按鈕），不看最後一則是什麼，也不會因為後面來了別種通知就消失
    // 現況＝設備樹與帳號列表一起看：任何一邊說失效就照列（設備樹離開「設備與帳號」頁後會停在舊值）、說已恢復才不列、兩邊都不知道照列（#2730）
    const noticeGos = computed(() => noticeGoRows(noticeLog.value, { now: Date.now(), loginLost: node => claudeLoginLostEither(acctDevs.value, acctRoster.value, node), quotaOut: (node, since) => claudeQuotaOutFromRoster(acctRoster.value, node, { since }), chatState: chatStateIn(friends.value) }))
    // 登入失效、夥伴要重新登入、額度：開「設備與帳號」那台電腦的細部頁（「重新登入」在那裡）；那台不在清單裡就停在設備列表
    // 前往對話（#3083）：進那位的對話（畫面上還有沒抄下來的金鑰時照舊先問）
    const goNotice = go => { if (go?.page === 'devices') openSetting('devices'); else if (go?.page === 'acct') void openAcct({ tab: 'devices', node: go.node }); else if (go?.page === 'chat') askBeforeLeave(null, () => openChat(go.friendId)) }
    const settingRows = computed(() => mobileSettingRows({ skin: prefs.skin, name: myName.value, hasUpload: selfHasUpload.value, vibrateNudge: prefs.vibrateNudge, vibrateMsg: prefs.vibrateMsg, ttsAuto: prefs.voice?.tts_auto === true, sttLang: prefs.voice?.stt_lang, playView: playView.value, version: info.version, devices: acctDevs.value, accountCount: rosterAccountCount(acctMy.value) }))
    const settingCat = computed(() => (fourthPage.value?.kind === 'setting' ? fourthPage.value.cat : ''))
    const settingTitle = computed(() => mobileSettingTitle(settingCat.value))
    // 進階設定（#2923）：清單 → 某一家是多一層（跟指引單篇一樣），系統返回鍵回清單
    const advVendor = computed(() => advancedVendorOf(settingCat.value))
    const isAdvanced = computed(() => settingCat.value === ADVANCED_KEY || advVendor.value !== '')
    const advancedLayout = ATTRS_ANDROID.layout
    const openAdvanced = vendor => fourthNav.pushLayer(settingPage(advancedKey(vendor)))
    // 頭像風格（#2826）：「個人」底下多一層，系統返回鍵回「個人」
    const avSelf = computed(() => selfSeed(info.node, info.window_name))
    const avMates = computed(() => sampleSeeds(friends.value))
    const openAvatarStyle = () => fourthNav.pushLayer(settingPage(AVATAR_STYLE_PAGE))
    // 設定 → 更新：版本紀錄從後台公開的 asn_site_releases 讀（Rust 端讀成功的留 10 分鐘），讀不到照實說（#462）
    const rel = reactive(initialReleases())
    let relBusy = false
    const loadRel = async (force = false) => {
      if (relBusy || rel.phase === 'loading') return
      relBusy = true
      const prev = { ...rel }
      if (prev.phase !== 'ok') rel.phase = 'loading'   // 已有資料的重讀不閃成「讀取中」（紅點不能跟著閃掉）
      // force 預設 false：Rust 端讀成功的只留 10 分鐘，比我們的 30 分鐘過期短，所以重讀不會拿到比 30 分鐘更舊的快取
      const res = await loadReleases(f => siteApi.siteReleases(f), { force })
      Object.assign(rel, stampReleases(prev, res, Date.now()))
      relBusy = false
    }
    // 版本紀錄（Play 新版提示用）：啟動讀、資料過期（30 分鐘）時回前景／進設定分頁／進更新頁再讀、讀失敗退避重試（30 秒、2 分、5 分、15 分，之後每 30 分；背景不試）
    const relRefresh = createReleasesRefresher({ getRel: () => rel, load: () => loadRel(), isForeground: () => document.visibilityState === 'visible' })
    setFgListener(fg => relRefresh.onForeground(fg))
    releasesHook.refresh = () => loadRel()   // 每 6 小時重讀一次（遠端「更新」鈕靠版本紀錄知道最新版號，#2984）
    const relLog = computed(() => buildLogView({ entries: rel.entries, current: info.version, available: null }))
    const relNote = computed(() => releasesNote(rel))
    const playView = computed(() => playUpdateView(rel, info.version))
    const rowHasDot = key => key === 'update' && playNewVersion.value !== ''
    const openPlay = () => { void openPlayStore(url => openLink(url)) }   // 既有的 open_link（手機走系統 Intent；Android 會用 Play App 開這個 https 網址）
    void relRefresh.run()   // 啟動就讀版本紀錄，紅點才有依據
    watch(settingCat, c => { if (c === 'update' && releasesStale(rel, Date.now())) void loadRel() })   // 更新頁：過期或沒讀過才讀
    watch(() => nav.tab, t => { if (t === 'me') relRefresh.check() })   // 進設定大分頁：過期才讀
    // 雲端代理（#756）：進這一頁才讀清單、每 20 秒更新（看代理是否上線）；離開這一頁金鑰與剪貼簿都清掉
    const cloud = createMobileCloud({
      api: cloudApi, status: authApi.status, reactive,
      clip: { write: t => navigator.clipboard.writeText(t) },
      timer: { set: (f, ms) => setTimeout(f, ms), clear: id => clearTimeout(id) },
    })
    const cloudSt = cloud.state, cloudLayout = ATTRS_ANDROID.layout   // 「雲端代理」頁的版面（畫面在 parts/cloud-panel.mjs，行為都在 cloud）
    let cloudStop = null
    watch(settingCat, (c, old) => {
      if (c === 'cloud') {
        void cloud.load()
        cloudStop?.(); cloudStop = startCloudPoll({ load: () => cloud.load(), screen: pageScreen })
      } else if (old === 'cloud') {
        cloudStop?.(); cloudStop = null
        void cloud.leave().then(() => { if (cloudSt.msg) showResult('fail', cloudSt.msg) })   // 頁面已關：丟金鑰、清不掉的提示改用一句話提示
      }
    })
    setFourthKeepMs(() => (cloudSt.created ? CLOUD_KEY_KEEP_MS : FOURTH_KEEP_MS))   // 金鑰還在畫面上時，內頁切走後最多留 30 分鐘
    setCheckFourth(() => { if (cloudSt.created && fourthExpired(fourthSt.fourth, Date.now(), CLOUD_KEY_KEEP_MS)) cloud.markExpired(); return fourthNav.check(fourthKeepMs()) })
    document.addEventListener('visibilitychange', () => { if (!document.hidden) cloud.onVisible() })
    // 設備與帳號（#268）開的是名單設備卡「選項」的同一頁（先看設備列表），其他分類開該分類的內頁；浮層開著時不開（lib/mobile/mobile-nav.mjs 擋）
    const openSetting = key => { if (ACCT_SETTING_KEYS.includes(key)) void openAcct({ tab: key }); else askBeforeLeave(settingPage(key), () => fourthNav.openPage(settingPage(key))) }
    const about = computed(() => aboutView({ deviceName: info.window_name }))
    // 登入頁（含授權網址）交給系統開；成功回空字串，失敗回要給人看的白話。log 只記原因、網址一律遮掉（登入網址與代碼不進 log）
    const openLoginPage = async (url, failText) => {
      try { await openLink(url); return '' } catch (e) { console.info('[ASN] 開啟登入頁失敗', String(e?.message ?? e).split(url).join('（網址略）')); return failText }
    }
    const openAboutLink = url => { if (isAboutUrl(url)) openLink(url)?.catch(e => console.info('[ASN] 開啟連結失敗', String(e?.message ?? e))) }   // 交給系統瀏覽器（Rust 端 open_link 只放行 http／https）
    const notifyList = notifyItems(capsAndroid), notifyLayout = ATTRS_ANDROID.layout   // 「提醒與聲音」頁的項目（由手機的能力表算出）與版面；prefs.vibrate*、推播開關的接線留在這裡（元件只發事件）
    const setNotifyPref = ({ key, on }) => { prefs[key] = on === true }
    const voiceList = voiceItems(capsAndroid), voiceLayout = ATTRS_ANDROID.layout
    const voiceVoices = ref([])
    const loadVoiceVoices = async () => { const r = await readVoices().catch(() => null); voiceVoices.value = (r?.voices ?? []).map(v => ({ id: v.id, label: v.name || v.id })) }
    watch(settingCat, c => { if (c === 'voice') void loadVoiceVoices() })
    const setVoicePref = patch => { prefs.voice = normalizeVoicePrefs({ ...prefs.voice, ...patch }) }
    // 「外觀」頁：項目由手機的能力表與 LOOK_CUSTOM.mobile（設定值清單：自訂選項手機「無（未做）」，所以只有外觀三選一）算出；選外觀直接寫 prefs.skin。
    // 對話窗固定的三個值（頭像模式、文字底色、工具列位置）原本寫死在 m.html，現在取自 MOBILE_FIXED_LOOK（值照舊）
    const lookList = lookItems(capsAndroid, LOOK_CUSTOM.mobile), lookLayout = ATTRS_ANDROID.layout, setSkin = k => { prefs.skin = k }, fixedLook = MOBILE_FIXED_LOOK
    // 「更新」頁：手機由 Google Play 更新，只有 Play 那一項
    const updateList = PLAY_ITEMS, updateLayout = ATTRS_ANDROID.layout
    const profileLayout = ATTRS_ANDROID.layout   // 「個人」頁版面（手機是 stack；大頭貼選檔後的流程仍在 pickAvatar，元件只畫畫面）
    const aboutLayout = ATTRS_ANDROID.layout, aboutLogViewer = ABOUT_LOG_VIEWER.mobile   // 「關於」頁版面與「記錄」卡（手機沒有，見設定值清單 open-ui-log 那一列）
    // 官網、隱私權政策開瀏覽器（openAboutLink）；版本紀錄＝「更新」頁（openSetting('update')）、使用指引＝指引頁（openGuides），都在 App 內；事件在 m.html 的 asn-about-panel 上接
    const openGuides = () => askBeforeLeave(guidePage(), () => fourthNav.openPage(guidePage()))
    const leaveSt = reactive({ ask: null })
    const leave = createLeaveAsk({ nav, st: leaveSt, go, back: () => fourthNav.backOnce(), needs: next => !!cloudSt.created || needsLeaveAsk(fourthSt.fourth, next, { draft: lchDraft.value }) })
    const askBeforeLeave = (next, run) => { leave.ask(next, () => { cloud.confirmLeave(); run() }) }   // 本人按了離開：丟掉金鑰不再另外提示
    const answerLeave = ok => leave.answer(ok)
    const leaveAsk = computed(() => leaveSt.ask)
    const leaveText = computed(() => (cloudSt.created ? CLOUD_LEAVE_TEXT : LEAVE_ASK_TEXT))   // 雲端代理的金鑰還在畫面上時問的是另一句
    // 系統返回鍵：金鑰還在畫面上時先問一次（取消這次返回、開「要離開嗎」；選離開才丟金鑰、再返回一次）
    setKeyBackGuard(() => {
      if (!cloudSt.created || nav.sheet || fourthNav.busy()) return false
      history.pushState(fourthNav.state(), '')
      leave.ask(null, () => { cloud.confirmLeave(); void cloud.leave(); fourthNav.backOnce() })
      return true
    })
    watch(() => nav.sheet, s => leave.onSheet(s))
    const openGuide = key => fourthNav.pushLayer(guidePage(key))   // 篇目列表 → 單篇：多一層，返回鍵回列表
    // ---------- 開新夥伴（遠端開視窗）：手機只下指令，視窗開在那台電腦上。要本人簽章（Rust 端沒憑證就不送） ----------
    const lch = reactive({ ...initialLaunch(), vphase: 'sending' })
    const lchData = reactive({ machines: {}, loaded: false, error: '' })
    watch(() => lchData.machines, m => setNodePlatforms(m, { node: info.node, phone: true }), { immediate: true })   // 手機還是電腦只有 node-platform.mjs 一份判斷（#1829）
    const acctSigned = () => (acct.value.known ? acct.value.signed_in : null)   // 還沒查到登入狀態＝null，不是「沒登入」
    const lchCtx = computed(() => ({ machines: lchData.machines, loaded: lchData.loaded, signedIn: acctSigned(), authError: acct.value.error, friends: friends.value, cloudOnline: nodeCloudOnline.value }))
    const lchDevices = computed(() => launchDevices(friends.value, { selfNode: info.node, nodeNames: nodeNames.value, nodeOrder: nodeOrder.value, removed: devPrefs.deviceRemoved, ...lchCtx.value }))
    const lchElig = computed(() => (lch.node ? launchEligibility(lch.node, lchCtx.value) : { ok: false, reason: '' }))
    const lchChoices = computed(() => launchChoices(lchData.machines[lch.node]))
    // 只選廠牌（#2354）：開法由 autoRunFor 自動決定（跟電腦版同一份），畫面上沒有「運行」。卡片右邊的短標示：尚未安裝／尚未登入（反灰、不能選）、無終端畫面
    // 「尚未登入」只在讀過那台電腦、而且回報還新鮮的帳號回報時才標（不在這裡新增讀取；沒讀過就不標）；回報裡 Gemini 偵測不到登入，永遠不標
    const lchLauncher = computed(() => lchData.machines[lch.node]?.launcher ?? null)
    const lchCardsOf = node => launchVendorCards(lchData.machines[node]?.launcher, { loggedOut: loggedOutFromStates(vendorStatesOf(acctAllDevs.value.find(d => d.key === node))) })
    const lchVendors = computed(() => lchCardsOf(lch.node))
    const lchRow = computed(() => lchVendors.value.find(v => v.id === lch.vendor) ?? null)
    // 經 pi（D2 #422）：那台回報的 pi 模型清單（要開放遠端管理）；預設第一個
    const lchPi = computed(() => launchPiChoice(lchRow.value, lchLauncher.value))
    const lchAuto = computed(() => autoRunFor(lchRow.value, { local: false, piInstalled: remotePi(lchLauncher.value).installed, piReady: lchPi.value.ok, piWhy: lchPi.value.why }))
    // 型號（#2355 P4）：清單是那台回報的摘要，跟電腦版同一份判斷（remote-launch-models.mjs）；那台沒有 launch_model 就不出下拉、寫一句說明。
    // 「再查一次」只是重新向後台問一次（那台會自己定期更新，手機叫不動它重讀）
    const lchModelViews = ref({})
    const lchModelLoader = createModelLoader({
      where: 'remote',
      fetch: async ({ force, retry }) => {
        if (force || retry) { await loadLaunchers(); if (!lchData.loaded) throw new Error(lchData.error || '查不到那台的設定') }
        return lchLauncher.value
      },
      onChange: viewsSetter(lchModelViews),
    })
    const lchModelChoice = computed(() => remoteLaunchModelChoice(lchLauncher.value, lchRow.value, lchAuto.value.run))
    const lchModel = computed(() => launchModelView(lchModelChoice.value, lchModelViews.value[lchModelChoice.value.vendor]))
    const lchModelPick = computed(() => pickedModel(lchModel.value, lch.model))
    const reloadLchModels = () => { const c = lchModelChoice.value; if (c.kind === 'list') void lchModelLoader.load(c.vendor, { force: true }) }
    const resetLchModels = () => { lchModelLoader.reset(); lchModelViews.value = {} }
    const lchReq = computed(() => buildLaunchRequest(lch, { run: lchAuto.value.run, row: lchRow.value, launcher: lchLauncher.value, model: lchModelPick.value }))
    const lchCheck = computed(() => ({ run: lchAuto.value.ok ? lchAuto.value.run : null, why: lchAuto.value.why, piOk: !!lchReq.value, modelOk: !lch.model || !!lchModelPick.value }))
    const lchFormErr = computed(() => (lch.node ? launchFormError(lch, lchElig.value, lchCheck.value) : ''))
    const lchPickErr = computed(() => (lch.node ? launchPickError(lch, lchElig.value, lchCheck.value) : ''))
    function pickLaunchVendor(v) { if (v.disabled) return; Object.assign(lch, { vendor: v.id, profile: v.profileId, piModel: '', model: '' }) }
    let lchRun = 0, lchDone
    async function loadLaunchers({ keep = false } = {}) {
      const run = ++lchRun
      lchData.error = ''
      return (lchDone = (async () => {
        try {
          const got = await mobileLaunchApi.launchers()
          if (run !== lchRun) return lchDone
          lchData.machines = machinesByNode(got); lchData.loaded = true
        } catch (e) {
          if (run !== lchRun) return lchDone
          if (keep && lchData.loaded) { console.info('[ASN] 各台電腦的設定重查失敗，沿用上次的', String(e?.message ?? e)); return }
          lchData.loaded = false; lchData.error = launchErrorText(e)
        }
      })())
    }
    function pickLaunchDevice(node) {
      if (!launchEligibility(node, lchCtx.value).ok) return
      const c = launchChoices(lchData.machines[node])
      if (node !== lch.node) { lch.model = ''; resetLchModels() }   // 換一台電腦：型號清單是那台自己的，舊的選擇與讀取結果都不留
      Object.assign(lch, { node, deviceLabel: lchDevices.value.find(d => d.key === node)?.label ?? '', error: '' })
      const vs = lchCardsOf(node).filter(v => !v.disabled)
      if (!vs.some(v => v.id === lch.vendor)) { const v = vs[0]; Object.assign(lch, { vendor: v?.id ?? '', profile: v?.profileId ?? '', piModel: '', model: '' }) }
      if (!c.cwds.includes(lch.cwd)) lch.cwd = c.cwds[0] ?? ''
      if (!lch.name.trim()) lch.name = defaultPartnerName(friends.value, lch.profile)
    }
    const openLaunch = (node, vendor = '') => askBeforeLeave(launchPage(), () => openLaunchNow(node, vendor))   // 金鑰還在畫面上時先問；vendor＝新手引導卡指定的那一家
    function openLaunchNow(node, vendor = '') {
      const isLaunch = fourthPage.value?.kind === 'launch'
      // 還在開：回到進度畫面；內頁的開新夥伴還在填：切過去接著填（都不重來）
      if (launchInProgress(lch) || (isLaunch && lch.phase === 'form')) { if (isLaunch) goTab(PAGE_TAB); else fourthNav.openPage(launchPage()); return }
      if (nav.sheet) return
      Object.assign(lch, initialLaunch(), { vphase: 'sending' })
      resetLchModels()
      if (!fourthNav.openPage(launchPage())) return
      void loadLaunchers().then(() => fourthNav.whenSettled()).then(() => {   // 從設備細部頁進來時，換頁要等導覽做完，才推第 2 步
        if (!node) return
        pickLaunchDevice(node)
        const v = vendor ? lchCardsOf(node).find(x => x.id === vendor && !x.disabled) : null
        if (v) pickLaunchVendor(v)   // 新手引導卡：選好那一家
        nextLaunch()
      })
    }
    const lchStep = computed(() => (fourthPage.value?.kind === 'launch' && !!lch.node && lch.phase === 'form' ? fourthPage.value.step : 1))
    const lchDraft = computed(() => lchStep.value > 1)
    const lchCanNext = computed(() => !!lch.node && (lchStep.value === 1 ? lchElig.value.ok : !lchPickErr.value))
    function nextLaunch() { if (!lchCanNext.value || fourthPage.value?.kind !== 'launch' || lchStep.value === 3) return; lch.error = ''; fourthNav.pushLayer(launchPage(lchStep.value + 1)) }
    const lchProgress = computed(() => (lch.phase === 'form' ? null : { vphase: lch.vphase, text: lch.text, stopped: lch.stopped, reached: lch.reached }))
    const lchActions = computed(() => (lchProgress.value ? launchStage({ progress: lchProgress.value }).actions : []))
    const lchChips = computed(() => launchChips({ device: lch.deviceLabel, vendor: lchRow.value?.label, model: lch.piModel || lchModel.value.models?.find(m => m.id === lch.model)?.label, name: lch.name }))
    const closeLaunch = () => fourthNav.closePage()
    const bindLate = v => {
      ({
        acctMy = acctMy, acctAllDevs = acctAllDevs, acctDevs = acctDevs, acctRoster = acctRoster, openAcct = openAcct,
        selfHasUpload = selfHasUpload, acct = acct, myName = myName
      } = v)
    }
    return {
      guides, guideOpen, kp, loadKnown, forgetKnown, reaccept, reacceptAsk, reacceptNo, reacceptYes, dn,
      dnBad, dnHint, devRenameStart, devRenameCancel, devRenameSave, vp, onRemoteStarted, onRemoteEnded,
      peerStrip, openPeerSheet, openMethodSheet, closeMethodSheet, confirmKnown, methodPickInstead, scanPeer,
      fs, fpShowStart, fpShowRetry, fpShowEnd, fpShowScan, closePeerSheet, choosePeer, peerSheetTitle,
      peerSheetBody, replaceSt, replaceFlow, replaceCards, replacePick, replaceDo, replaceKeep, noticeGos,
      goNotice, settingRows, settingCat, settingTitle, rel, loadRel, relLog, relNote, playView, rowHasDot,
      openPlay, cloud, cloudSt, cloudLayout, openSetting, about, openLoginPage, openAboutLink, notifyList,
      notifyLayout, setNotifyPref, voiceList, voiceLayout, voiceVoices, setVoicePref, lookList, lookLayout, setSkin, fixedLook, updateList, updateLayout,
      profileLayout, aboutLayout, aboutLogViewer, openGuides, askBeforeLeave, answerLeave,
      leaveAsk, leaveText, openGuide, lch, lchData, acctSigned, lchCtx, lchDevices, lchElig, lchChoices,
      lchVendors, lchRow, lchPi, lchAuto, lchModelLoader, lchModelChoice, lchModel, reloadLchModels, lchReq,
      lchFormErr, pickLaunchVendor, loadLaunchers, pickLaunchDevice, openLaunch, lchStep, lchDraft, lchPickErr, lchProgress, lchActions, lchChips,
      lchCanNext, nextLaunch, closeLaunch, bindLate,
      advVendor, isAdvanced, advancedLayout, openAdvanced, ADVANCED_TEXT,
      avSelf, avMates, openAvatarStyle, setAvatarStyle, AVATAR_STYLE_PAGE
    }
}
