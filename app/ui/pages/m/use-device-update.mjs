// 手機設備詳情的 ASN 版本區（#2983 乙）：版本下面寫哪一句、放不放「更新」鈕、按下去做什麼。畫面在 parts/device-detail.mjs。
// 別台走遠端更新（lib/update/remote-update*.mjs，跟電腦版名單同一套）；這支手機自己走原本的自我更新：
// 官網版＝名單上方那條的下載安裝、Play 版＝開 Play。依賴由 m.js 傳進來（不在這裡 import boot.mjs），測試才能直接掛。
import { DEVICE_DETAIL_TEXT as TEXT } from '../../lib/device/device-order.mjs'
import { UPDATE_UNAVAILABLE, bannerText } from '../../lib/mobile/mobile.mjs'
import { playUpdateView } from '../../lib/update/play-update.mjs'
import { createRemoteUpdateFlow } from '../../lib/update/remote-update-flow.mjs'
import { SITE_PLATFORM, behindSiteLatest, remoteUpdateView } from '../../lib/update/remote-update.mjs'
import { latestVersionOn, releasesNote, releasesStale } from '../../lib/update/releases.mjs'

const button = (label, busy = false) => ({ label, disabled: busy, state: busy ? 'busy' : '' })

// cur＝詳情看的那一台（設備列）、onScreen＝詳情這一頁正在畫面上、rel／loadRel＝版本紀錄、api＝updateApi 的遠端兩支、
// upd／startSelf／checkSelf＝官網版的自我更新（checkSelf 查官網的更新清單，結果記在 upd.checked）、playView／openPlay＝Play 版的。timers＝測試換掉時鐘與計時器
export function useDeviceUpdate({ cur, onScreen, rel, loadRel, api, errorText, upd, startSelf, checkSelf, playView, openPlay, timers = {} }) {
  const { computed, reactive, ref, watch } = globalThis.Vue
  const mine = ref({}), errs = reactive({}), statusUnread = ref(false)
  const shown = computed(() => (onScreen.value && cur.value && cur.value.cloud !== true ? cur.value : null))   // 雲端沒有版本區
  const remoteKey = computed(() => (shown.value && !shown.value.self && !shown.value.phone ? shown.value.key : ''))   // 要查遠端狀態的那一台（電腦）

  let asked = 0   // 「讀不讀得到狀態」只認最後發出的那一次查詢，舊的晚回來不算
  const remoteStatus = () => {
    const n = ++asked
    const mark = unread => { if (n === asked) statusUnread.value = unread }
    return api.remoteStatus().then(r => { mark(false); return r }, e => { mark(true); throw e })
  }
  const flow = createRemoteUpdateFlow({
    mine, errs, errorText, ...timers,
    isHidden: () => !remoteKey.value || document.visibilityState === 'hidden',   // 沒開著電腦的詳情＝沒人在看：沒有進行中的更新就不排下一次
    api: { remoteStatus, remoteRequest: node => api.remoteRequest(node) },
  })

  const onOpen = () => {
    if (shown.value && releasesStale(rel, Date.now())) void loadRel()   // 官網版啟動時不讀版本紀錄，開詳情時沒讀過或過期就讀
    if (remoteKey.value) void flow.refresh().then(flow.schedule)
    else flow.schedule()
  }
  // 打開這支手機自己的詳情查一次官網的更新清單（#3009）。有新版、下載中、失敗時不查；回到前景也不查，免得蓋掉安裝提示
  const onEnter = () => {
    onOpen()
    if (shown.value?.self && upd.enabled && upd.phase === 'idle') void checkSelf()
  }
  watch(() => shown.value?.key ?? '', onEnter, { immediate: true })
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? onOpen() : flow.schedule()))

  const latest = () => latestVersionOn(rel.entries, SITE_PLATFORM)
  // 不用更新時的那一句：版本紀錄讀不到就照說，比得出來才寫「已是最新」
  const noteOrLatest = version => releasesNote(rel) || (version && latest() && !behindSiteLatest(version, rel) ? TEXT.latest : '')
  const noPlayNews = p => (p.kind === 'latest' ? TEXT.latest : releasesNote(rel))

  // 這支手機自己：要不要更新以它自己的更新管道為準（官網版看更新清單、Play 版看 Play 上的版本），不是官網的電腦版版號
  const selfView = () => {
    if (!upd.enabled) {
      const p = playView.value
      return p.kind === 'new' ? { line: TEXT.newer(p.version), button: button(TEXT.update) } : { line: noPlayNews(p) }
    }
    if (upd.phase === 'downloading') return { line: bannerText(upd), button: button(TEXT.updating, true) }
    if (upd.phase === 'failed') return { line: bannerText(upd), err: true, button: button(TEXT.retry) }
    if (upd.phase === 'available') return { line: TEXT.newer(upd.version), hint: upd.hint, button: button(TEXT.update) }
    const done = upd.checking ? '' : upd.checked   // 還沒查完不寫；重查中也不端出上一次的結果
    return { line: done === 'ok' ? TEXT.latest : done === 'error' ? UPDATE_UNAVAILABLE : '' }
  }

  // 別支手機：跟 Play 上的版本比（官網的電腦版常常先出）；這裡沒有鈕
  const phoneView = d => {
    if (!d.asnVersion) return null
    const p = playUpdateView(rel, d.asnVersion)
    return p.kind === 'new' ? { line: TEXT.newer(p.version), help: TEXT.onThatPhone, helpLabel: TEXT.onThatPhoneLabel } : { line: noPlayNews(p) }
  }

  const computerView = d => {
    const version = d.asnVersion
    // 進行中與失敗先看：版本紀錄讀不到、或那台暫時沒有版本（更新中重開、裝完沒起來）都照樣顯示。
    // 只有確定它已經是最新，舊的要求紀錄才不算數
    const current = Boolean(version && latest()) && !behindSiteLatest(version, rel)
    const job = current ? null : remoteUpdateView(mine.value, d.key, true, errs[d.key])
    if (job?.busy) return { line: mine.value[d.key]?.state === 'taken' ? TEXT.installing : TEXT.sent, busy: true, hint: statusUnread.value ? TEXT.statusUnread : '', button: button(TEXT.updating, true) }
    if (job?.tone === 'err') return { line: TEXT.failed, err: true, help: job.title, helpLabel: TEXT.failedLabel, button: button(TEXT.retry) }
    if (!version) return null
    if (!behindSiteLatest(version, rel)) return { line: noteOrLatest(version) }
    const line = TEXT.newer(latest())
    return job ? { line, button: button(TEXT.update) } : { line, hint: statusUnread.value ? TEXT.statusUnread : '' }
  }

  const devUpdate = computed(() => {
    const d = shown.value
    if (!d) return null
    if (d.self) return selfView()
    return d.phone ? phoneView(d) : computerView(d)
  })

  const pressDevUpdate = () => {
    const d = shown.value
    if (!d) return
    if (!d.self) void flow.request(d.key)
    else if (upd.enabled) void startSelf()
    else openPlay()
  }

  return { devUpdate, pressDevUpdate }
}
