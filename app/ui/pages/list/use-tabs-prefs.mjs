import { chatListRows, chatRowsUnread, filterChatRows, lastTrafficAt } from '../../lib/roster/recent.mjs'
import { withPartnerLines, withRowLines, withUnreadGroup } from '../../lib/roster/unread-group.mjs'
import { placeGroups } from '../../lib/roster/dims.mjs'
import { withPinnedGroup } from '../../lib/roster/pinned-group.mjs'
import { lastWords, lastWordsAt } from '../../lib/mobile/mobile.mjs'
import { partnerLine } from '../../lib/partner/partner-line.mjs'
import { rowLineOf } from '../../lib/partner/row-line.mjs'
import { nodeLabelOf } from '../../lib/account/account-roster.mjs'
import { isMergedAway } from '../../lib/notice/notice.mjs'
import { AD_MS, FIXED_TABS, createFirstLook, firstTabKey, topOf, goAd, moreUnread, nextAd, normalizeTab, adOpener, openAdWith, prevAd, railSlots } from '../../lib/roster/tabs.mjs'
import { panelItem } from '../../lib/settings/panels.mjs'
import { friendMatchesQuery, normalizeSearchQuery, rosterOrder, rosterShownGroups } from '../../lib/chat/search.mjs'
import { plain } from '../../lib/chat/text.mjs'
import { isAvatarDataUrl, removeAvatarUpload } from '../../lib/avatar/avatar.mjs'
import { useAvatarPick } from '../../lib/avatar/avatar-pick.mjs'
import { normalizeClose, normalizeFrame } from '../../lib/settings/prefs.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { authApi, autostartApi, bridgeApi, linkApi, settingsApi, uiScaleApi } from '../../lib/core/tauri.mjs'
import { normalizeUiScale } from '../../lib/settings/ui-scale.mjs'
import { ROSTER_CONNECTING_TEXT, ROSTER_LOAD_FAIL_TEXT } from '../../lib/account/relogin-bar.mjs'
import { injectPendingGroups } from '../../lib/partner/partner.mjs'
import { guideFor } from '../../lib/mobile/mobile-guides.mjs'
import { shellKind } from '../../shells/current-shell.mjs'
import { clampCompactN, clampCompactQuota } from '../../lib/settings/compact-handoff.mjs'
import { isNoticeFriend, withoutNoticeItems } from '../../lib/notice/notice.mjs'
import { ARCHIVE_GROUP_KEY, activeFriends, archivedFriends, withArchivedGroup } from '../../lib/partner/archive.mjs'
import { pinnedTargets, sortPinned } from '../../lib/chat/chat-pins.mjs'
import { reactive, ref, computed, nextTick, watch } from './boot.mjs'
import {
  applyBridgeStatus, applyGuard, autostart, bridge, chatPins, closeTo, devPrefs, frame, guard, info,
  projectsShown, savedMe, skin, uiScale
} from './startup-prefs.mjs'
import {
  activityTick, avatars, conn, core, dims, friendsAct, hidesOwnTab, hub, keptDevices, nodeKinds, nodeNames, refreshRooms, roomRows, roomsPace, rosterReady,
  setLastSyncedAvatar, ui, win
} from './core-roster.mjs'
import { isNarrow } from '../../lib/roster/merge.mjs'
import { placeSubmenu } from '../../lib/roster/menu-place.mjs'
import { winSize } from '../../lib/core/win-size.mjs'
import { withRoomsGroup } from '../../lib/roster/narrow-chat-tab.mjs'
import { ROSTER_EMPTY_TEXT, keepOnlyView, narrowRosterPlan, noComputerYet, onlyEmptyText, onlyViewOptions, searchEmptyText } from '../../lib/roster/narrow-phone-frame.mjs'
import { LAUNCH_DEVICES_TEXT } from '../../lib/partner/partner-launch-ui.mjs'
import { caps, isWeb } from '../../shells/current-shell.mjs'
import { launchPending } from './launch-state.mjs'
import { adI, ads, byProject, pages, projectRooms, railMax, selfDeviceName, shotTab, shownDim } from './ads-terms.mjs'

export function useTabsPrefs() {
    const tab = shotTab, moreOpen = ref(false)
    let adTimer = null
    const startAds = () => { clearInterval(adTimer); adTimer = setInterval(() => { adI.value = nextAd(adI.value, ads.value.length) }, AD_MS) }
    if (info.shot && Number.isInteger(savedMe.shotAd)) adI.value = savedMe.shotAd
    else startAds()
    const stepAd = d => { adI.value = d < 0 ? prevAd(adI.value, ads.value.length) : nextAd(adI.value, ads.value.length); if (!info.shot) startAds() }
    const jumpAd = i => { adI.value = goAd(i, ads.value.length); if (!info.shot) startAds() }
    setInterval(() => void roomsPace.tick(), 10_000)
    void refreshRooms('start')
    const query = ref('')
    const foldKept = reactive({ [ARCHIVE_GROUP_KEY]: true }), foldFound = ref({})
    const collapsed = computed(() => (normalizeSearchQuery(query.value) ? foldFound.value : foldKept))
    watch(query, () => { foldFound.value = {} })
    const dev = pages
    const isDevice = computed(() => !FIXED_TABS.some(t => t.key === tab.value))
    const top = computed(() => topOf(tab.value))
    let lastDevTab = isDevice.value ? tab.value : ''
    watch(tab, t => { if (topOf(t) === 'partners' && t) lastDevTab = t })
    const moreWrap = ref(null), morePop = ref(null), morePos = reactive({ x: 0, y: 0 })
    const toggleMore = async e => {
      moreOpen.value = !moreOpen.value
      await nextTick()
      const pop = morePop.value?.getBoundingClientRect(), anchor = moreWrap.value?.getBoundingClientRect()
      if (pop && anchor) Object.assign(morePos, placeSubmenu(anchor, { w: pop.width, h: pop.height }, winSize()))
      if (e?.detail === 0) morePop.value?.querySelector('button').focus()
    }
    const rail = ref(null)
    let railWatch = null
    const measureRail = () => {
      const el = rail.value
      if (!el) return
      const css = getComputedStyle(el), first = el.querySelector('.rtab')
      railMax.value = railSlots({ height: el.clientHeight, padding: (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0), tabHeight: first?.offsetHeight, gap: parseFloat(css.rowGap) || 0 })
    }
    watch(rail, el => {
      railWatch?.disconnect()
      railWatch = null
      if (!el) return
      measureRail()
      if (typeof ResizeObserver === 'function') { railWatch = new ResizeObserver(measureRail); railWatch.observe(el) }
    }, { flush: 'post' })
    watch(tab, () => { moreOpen.value = false })
    document.addEventListener('mousedown', e => { if (moreOpen.value && !moreWrap.value?.contains(e.target) && !morePop.value?.contains(e.target)) moreOpen.value = false }, true)
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !moreOpen.value) return
      if (morePop.value?.contains(document.activeElement)) moreWrap.value?.querySelector('button').focus()
      moreOpen.value = false
    })
    window.addEventListener('blur', () => { moreOpen.value = false })
    window.addEventListener('resize', () => { moreOpen.value = false })
    function goTop(key) {
      firstLook.settle()
      if (key !== 'partners') { tab.value = key; return }
      const keys = dev.value.all.map(x => x.key)
      tab.value = keys.includes(lastDevTab) ? lastDevTab : firstTabKey(dev.value.all, hidesOwnTab())
    }
    const chatQuery = ref('')
    const chatAll = computed(() => {
      void activityTick.value
      return chatListRows({ friends: activeFriends(friendsAct.value).filter(f => !isNoticeFriend(f) && !isMergedAway(f)), logOf: id => core.viewOf(id) ?? [], rooms: roomRows.value, now: Date.now() })
    })
    const lineNow = ref(Date.now())
    setInterval(() => { lineNow.value = Date.now() }, 60_000)
    const lineOf = f => partnerLine(f, lastWordsAt(core.viewOf(f.id) ?? []), lineNow.value)
    const accountRoster = ref(null)
    const setAccountRoster = v => { accountRoster.value = v }
    const friendById = computed(() => new Map(friendsAct.value.map(f => [f.id, f])))
    const rowNode = computed(() => nodeLabelOf(friendsAct.value, { nodeNames: nodeNames.value }))
    const pickedLineOf = row => {
      const f = friendById.value.get(row.id) ?? row
      return rowLineOf(dims.rowLine, f, { words: lastWordsAt(core.viewOf(f.id) ?? []), now: lineNow.value, roster: accountRoster.value, device: rowNode.value(f.node) })
    }
    const rowLine = f => (dims.rowLine ? pickedLineOf(f) : lineOf(f))
    const chatRows = computed(() => filterChatRows(chatAll.value, normalizeSearchQuery(chatQuery.value), (f, q) => friendMatchesQuery(f, q, plain))
      .map(x => (x.kind === 'room' ? x : { ...x, line: rowLine(x.friend) })))
    const pinnedExtra = computed(() => {
      const have = new Set(chatAll.value.map(x => x.id))
      const out = []
      // 封存優先：activeFriends 已把封存的排除，釘選紀錄照留（解除封存就回來）
      for (const t of pinnedTargets(chatPins.value, activeFriends(friendsAct.value).filter(f => !isNoticeFriend(f) && !isMergedAway(f)), roomRows.value)) {
        if (have.has(t.id)) continue
        const f = t.friend, r = t.room
        if (f) out.push({ kind: 'friend', id: f.id, at: lastTrafficAt(core.viewOf(f.id) ?? []), friend: f, line: rowLine(f) })
        else out.push({ kind: 'room', id: r.chatId, at: Number.isFinite(r.at) ? r.at : 0, room: r })
      }
      return filterChatRows(out, normalizeSearchQuery(chatQuery.value), (f, q) => friendMatchesQuery(f, q, plain))
    })
    const chatRowsPinned = computed(() => sortPinned([...chatRows.value, ...pinnedExtra.value], chatPins.value))
    const chatsUnreadN = computed(() => chatRowsUnread(chatAll.value))
    const partnersUnread = computed(() => dev.value.all.some(d => d.unread))
    const moreOn = computed(() => dev.value.more.some(d => d.key === tab.value))
    const moreUnreadN = computed(() => moreUnread(dev.value.more))
    watch(dev, d => { if (!normalizeTab(tab.value, d.all.map(x => x.key))) tab.value = firstTabKey(d.all, hidesOwnTab()) }, { immediate: true })
    const firstLook = createFirstLook({
      web: isWeb, tabs: () => dev.value.all, rooms: () => roomRows.value.length, loaded: () => rosterReady.value,
      wide: () => !isNarrow({ mode: ui.mode, width: win.width }), tab: () => tab.value, open: key => { tab.value = key },
    })
    watch([rosterReady, dev, roomRows], firstLook.look, { immediate: true })
    const shown = computed(() => {
      if (!isDevice.value && !isNarrow({ mode: ui.mode, width: win.width })) return []
      const { flat, tabKey, groupDim } = narrowRosterPlan({ narrow: isNarrow({ mode: ui.mode, width: win.width }), skin: skin.value, tabDim: dims.tabDim, groupDim: dims.groupDim, groupPicked: dims.groupPicked, tab: tab.value, only: keepOnlyView(onlyView.value, onlyOptions.value) })
      const o = { tabDim: dims.tabDim, tabKey, groupDim, selfNode: info.node, selfName: selfDeviceName.value, nodeNames: nodeNames.value, deviceOrder: devPrefs.deviceOrder, groupOrder: dims.groupOrder, sortBy: dims.sortBy, projects: projectsShown.value, rooms: projectRooms.value, searchKey: flat ? tabKey : null, query: query.value, plainText: plain, pins: chatPins.value }
      const rows = keptDevices(friendsAct.value)
      const base = withoutNoticeItems(rosterShownGroups(activeFriends(rows), o))
      const archived = rosterShownGroups(archivedFriends(rows), { ...o, rooms: [] }).flatMap(g => g.items).filter(f => !isNoticeFriend(f))
      return withArchivedGroup(injectPendingGroups(base, launchPending.value.filter(p => !tabKey || dims.tabDim !== 'device' || p.node === tabKey), groupDim), archived)
    })
    const narrowRooms = computed(() => (!byProject.value && isNarrow({ mode: ui.mode, width: win.width }) ? hub.rows({ query: query.value, plainText: plain }) : []))
    const onlyView = ref('')
    const onlyOptions = computed(() => (isNarrow({ mode: ui.mode, width: win.width }) ? onlyViewOptions(dims.tabDim, dev.value.all, skin.value) : []))
    watch(onlyOptions, opts => { onlyView.value = keepOnlyView(onlyView.value, opts) })
    const lastOf = id => lastWords(core.viewOf(id) ?? [])
    const placedGroups = () => withPinnedGroup(placeGroups(withUnreadGroup(withRoomsGroup(shown.value, narrowRooms.value, chatPins.value), chatAll.value, normalizeSearchQuery(query.value), lastOf, shownDim.value), dims.groupOrder), chatPins.value, rosterOrder(chatPins.value, dims.sortBy))
    const partnerGroups = computed(() => {
      const narrow = isNarrow({ mode: ui.mode, width: win.width })
      if (dims.rowLine) return narrow || isDevice.value ? withRowLines(placedGroups(), pickedLineOf) : []
      if (narrow) return withPartnerLines(placedGroups(), lineOf)
      return isDevice.value ? placedGroups() : []
    })
    const onlyLabel = computed(() => onlyOptions.value.find(o => o.value && o.value === onlyView.value)?.label ?? '')
    const emptyText = computed(() => (normalizeSearchQuery(query.value) ? searchEmptyText(onlyLabel.value) : conn.value === 'off' ? ROSTER_LOAD_FAIL_TEXT : conn.value !== 'on' ? ROSTER_CONNECTING_TEXT : onlyLabel.value ? onlyEmptyText(onlyLabel.value) : noComputerYet({ hosts: caps.hostAgents, rosterLoaded: rosterReady.value, nodeKinds: nodeKinds.value, nodeNames: nodeNames.value }) ? LAUNCH_DEVICES_TEXT.none : ROSTER_EMPTY_TEXT))
    const openAdUrl = adOpener(caps, linkApi)
    const openAd = a => openAdWith(a, openAdUrl)
    const { avBusy, avMsg, say, avApi, pickAvatar, uploadPicked } = useAvatarPick(ref, v => core.setSelfAvatar(v))
    const avFile = ref(null)
    const selfHasUpload = computed(() => isAvatarDataUrl(avatars.value[info.node]))
    const avMenu = ref(false)
    async function removeAvatar() {
      avBusy.value = true
      try {
        const r = await removeAvatarUpload(avApi)
        say(r.message)
        if (r.ok) { setLastSyncedAvatar(''); void authApi.setLastAvatar(null).catch(() => {}) }
      } finally { avBusy.value = false }
    }
    const prefFail = reactive({ at: '', text: '' })
    const trying = {}
    const tryPref = async (key, box, next, send) => {
      const t = (trying[key] ??= { last: 0, going: 0, kept: null })
      const mine = ++t.last
      if (!t.going++) t.kept = box.value
      box.value = next
      if (prefFail.at === key) prefFail.at = ''
      try {
        await send(next)
        t.kept = next
      } catch (e) {
        if (mine === t.last) {
          if (box.value === next) box.value = t.kept
          Object.assign(prefFail, { at: key, text: plainMessage(e) })
        }
      } finally { t.going-- }
    }
    const setFrame = v => tryPref('frame', frame, normalizeFrame(v), x => settingsApi.setFrame(x === 'native'))
    const setUiScale = v => tryPref('uiScale', uiScale, normalizeUiScale(Number(v)), x => uiScaleApi.set(x))
    const setCloseTo = v => tryPref('closeTo', closeTo, normalizeClose(v), x => settingsApi.setCloseToTray(x === 'tray'))
    const setGuard = async on => {
      guard.busy = true
      try { applyGuard(await settingsApi.guardSet(on)) } catch (e) { say(plainMessage(e)); applyGuard(await settingsApi.guardGet().catch(() => null)) } finally { guard.busy = false }
    }
    const resumeGuard = async () => {
      guard.busy = true
      try { await settingsApi.guardResume(); applyGuard(await settingsApi.guardGet()) } catch (e) { say(plainMessage(e)) } finally { guard.busy = false }
    }
    const setAutostart = async on => {
      autostart.busy = true
      try { await autostartApi.set(on); autostart.on = on } catch (e) { say(plainMessage(e)); autostart.on = await autostartApi.get().catch(() => autostart.on) } finally { autostart.note = (await autostartApi.note().catch(() => null)) || ''; autostart.busy = false }
    }
    const runBridge = async (fn, at = 'other') => {
      bridge.busy = true
      try { applyBridgeStatus(await fn()); bridge.failAt = '' } catch (e) { bridge.error = plainMessage(e); bridge.failAt = at; say(bridge.error) } finally { bridge.busy = false; bridge.confirm = false }
    }
    const readBridge = async (still = () => true) => {
      if (!caps.bridge || bridge.busy) return
      try { const now = await bridgeApi.status(); if (!bridge.busy && still()) applyBridgeStatus(now, bridge.failAt ? bridge.error : '') } catch (e) { console.warn('[ASN] 設定頁重讀收發室狀態沒成功', e) }
    }
    const setBridgeRemoteLaunch = on => runBridge(() => bridgeApi.setRemoteLaunch(on), 'bridge-launch')
    const setBridgeAutoResume = on => runBridge(() => bridgeApi.setAutoResume(on))
    const setBridgeCompact = (on, n, quotaPct) => runBridge(() => bridgeApi.setCompactHandoff(on, clampCompactN(n, bridge.compactN), clampCompactQuota(quotaPct, bridge.compactQuotaPct)))
    const setBridgeTermServer = on => runBridge(() => bridgeApi.setTermServer(on))
    const retryBridgeTermFetch = () => runBridge(() => bridgeApi.retryTermFetch())
    const setBridgePermPhone = on => runBridge(() => bridgeApi.setPermPhone(on), 'bridge-perm-phone')
    const setBridgeMobileView = on => runBridge(() => bridgeApi.setMobileView(on), 'bridge-mobile-view')
    const setBridgeScreenWatch = on => runBridge(() => bridgeApi.setScreenWatch(on))
    const setBridgeStatusNudge = on => runBridge(() => bridgeApi.setStatusNudge(on))
    const setBridgeUnaddressed = name => runBridge(() => bridgeApi.setUnaddressedTo(String(name ?? '')))
    const takeoverBridge = () => runBridge(() => bridgeApi.takeover())
    const panelGuide = computed(() => panelItem('guide', ui.panel.guide))
    const panelGuideNote = computed(() => guideFor(ui.panel.guide, shellKind)?.note ?? '')
  return { tab, moreOpen, stepAd, jumpAd, query, collapsed, dev, isDevice, top, moreWrap, morePop, morePos, toggleMore, rail, goTop, chatQuery, chatRows, chatRowsPinned, chatsUnreadN, partnersUnread, moreOn, moreUnreadN, onlyView, onlyOptions, shown, partnerGroups, emptyText, setAccountRoster, openAd, avBusy, avMsg, avFile, selfHasUpload, say, avMenu, pickAvatar, uploadPicked, removeAvatar, prefFail, setFrame, setUiScale, setCloseTo, setGuard, resumeGuard, setAutostart, setBridgeRemoteLaunch, setBridgeAutoResume, setBridgeCompact, setBridgeTermServer, retryBridgeTermFetch, readBridge, setBridgePermPhone, setBridgeMobileView, setBridgeScreenWatch, setBridgeStatusNudge, setBridgeUnaddressed, takeoverBridge, panelGuide, panelGuideNote }
}
