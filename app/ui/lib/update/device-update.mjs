// 設備詳情的 ASN 版本區（#2983 乙、#3494）：版本下面寫哪一句、放不放「更新」鈕、按下去做什麼。畫面在 parts/device-detail.mjs。手機與電腦窄版共用。
// 別台走遠端更新（lib/update/remote-update*.mjs，跟電腦版名單同一套）；手機自己由 Google Play 更新＝開 Play，沒有 playView 的殼（電腦）自己那台只寫版本。
// 依賴由各殼傳進來（不在這裡 import boot.mjs），測試才能直接掛。
import { DEVICE_DETAIL_TEXT as TEXT } from '../device/device-order.mjs'
import { playUpdateView } from './play-update.mjs'
import { createRemoteUpdateFlow } from './remote-update-flow.mjs'
import { behindSiteLatest, latestFor, remoteUpdateView } from './remote-update.mjs'
import { releasesNote, releasesStale } from './releases.mjs'

const button = (label, busy = false) => ({ label, disabled: busy, state: busy ? 'busy' : '' })

// cur＝詳情看的那一台（設備列）、onScreen＝詳情這一頁正在畫面上、rel／loadRel＝版本紀錄、api＝updateApi 的遠端兩支、
// playView／openPlay＝這支手機在 Play 上的版本狀態與開商店（電腦不傳）。timers＝測試換掉時鐘與計時器
export function useDeviceUpdate({ cur, onScreen, rel, loadRel, api, errorText, playView, openPlay, visibility = { hidden: () => false, watch: () => {} }, timers = {} }) {
  const { computed, reactive, ref, watch } = globalThis.Vue
  const mine = ref({}), errs = reactive({}), statusUnread = ref(false)
  const shown = computed(() => (onScreen.value && cur.value ? cur.value : null))
  const remoteKey = computed(() => (shown.value && !shown.value.self && !shown.value.phone && shown.value.cloud !== true ? shown.value.key : ''))

  let asked = 0
  const remoteStatus = () => {
    const n = ++asked
    const mark = unread => { if (n === asked) statusUnread.value = unread }
    return api.remoteStatus().then(r => { mark(false); return r }, e => { mark(true); throw e })
  }
  const flow = createRemoteUpdateFlow({
    mine, errs, errorText, ...timers,
    isHidden: () => !remoteKey.value || visibility.hidden(),   // 沒開著電腦的詳情＝沒人在看：沒有進行中的更新就不排下一次
    api: { remoteStatus, remoteRequest: node => api.remoteRequest(node) },
  })

  const onOpen = () => {
    if (shown.value && releasesStale(rel, Date.now())) void loadRel()   // 開詳情時版本紀錄沒讀過或過期就讀
    if (remoteKey.value) void flow.refresh().then(flow.schedule)
    else flow.schedule()
  }
  watch(() => shown.value?.key ?? '', onOpen, { immediate: true })
  visibility.watch(visible => (visible ? onOpen() : flow.schedule()))

  const latest = (platform = '') => latestFor(rel, platform)
  // 不用更新時的那一句：版本紀錄讀不到就照說，比得出來才寫「已是最新」
  const noteOrLatest = (version, platform = '') => releasesNote(rel) || (version && latest(platform) && !behindSiteLatest(version, rel, platform) ? TEXT.latest : '')
  const noPlayNews = p => (p.kind === 'latest' ? TEXT.latest : releasesNote(rel))

  // 這支手機自己：要不要更新看 Play 上的版本，不是官網的電腦版版號
  const selfView = () => {
    const p = playView?.value
    if (!p) return null
    return p.kind === 'new' ? { line: TEXT.newer(p.version), button: button(TEXT.update) } : { line: noPlayNews(p) }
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
    const current = Boolean(version && latest(d.platform)) && !behindSiteLatest(version, rel, d.platform)
    const job = current ? null : remoteUpdateView(mine.value, d.key, true, errs[d.key])
    if (job?.busy) return { line: mine.value[d.key]?.state === 'taken' ? TEXT.installing : TEXT.sent, busy: true, hint: statusUnread.value ? TEXT.statusUnread : '', button: button(TEXT.updating, true) }
    if (job?.tone === 'err') return { line: TEXT.failed, err: true, help: job.title, helpLabel: TEXT.failedLabel, button: button(TEXT.retry) }
    if (!version) return null
    if (!behindSiteLatest(version, rel, d.platform)) return { line: noteOrLatest(version, d.platform) }
    const line = TEXT.newer(latest(d.platform))
    return job ? { line, button: button(TEXT.update) } : { line, hint: statusUnread.value ? TEXT.statusUnread : '' }
  }

  const cloudView = d => {
    if (!d.asnVersion) return null
    if (d.updateState === 'available' && latest(d.platform)) return { line: TEXT.newer(latest(d.platform)) }
    if (d.updateState === 'current') return { line: TEXT.latest }
    return behindSiteLatest(d.asnVersion, rel, d.platform) ? { line: TEXT.newer(latest(d.platform)) } : { line: noteOrLatest(d.asnVersion, d.platform) }
  }

  const devUpdate = computed(() => {
    const d = shown.value
    if (!d) return null
    if (d.self) return selfView()
    if (d.cloud === true) return cloudView(d)
    return d.phone ? phoneView(d) : computerView(d)
  })

  const pressDevUpdate = () => {
    const d = shown.value
    if (!d) return
    if (!d.self) void flow.request(d.key)
    else openPlay?.()
  }

  return { devUpdate, pressDevUpdate }
}
