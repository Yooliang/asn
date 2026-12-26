import { narrowHeadView, narrowOpsView, narrowHasOps, narrowChatPaneProps, widePhoneChatPaneProps } from '../../lib/roster/narrow-chat-view.mjs'
import { headCallView } from '../../lib/call/head-call.mjs'
import { offlineView, roomHeadList } from '../../lib/rooms/group-offline.mjs'
import { USAGE_TEXT } from '../../lib/usage/usage-model.mjs'
import { readUsageBar, writeUsageBar } from '../../lib/usage/usage-pref.mjs'
import { setNarrowPhoneCss } from '../../lib/settings/phone-css.mjs'
import { afterSheetRecord, bindSheetBack, createSheetHold } from '../../lib/mobile/sheet-back.mjs'
import { createVoiceHold } from '../../lib/mobile/phone-dictation.mjs'
import { notifyToast } from '../../lib/notice/toast-notify.mjs'

const { computed, nextTick, ref, watch } = Vue

export const SHAKE_MS = 700
export const NARROW_LIST_PANE_PROPS = Object.freeze({ showBack: false, shotApi: null, voice: null })
const NO_PROPS = Object.freeze({})

export function useNarrowChat({ ui, paneOnly, mergedTabs, skin, askBox, paneOf, opsCtx, refreshOpsCtx, runOp, openGroup, voice = null, sheetNav = null, dict = null, call = null, caps, barApi = null, isPhone = false, extraPhoneCss = () => false, deviceCss = () => false, selfNode = () => '', open = async () => {}, cardView = () => null, skipCard = () => {}, log = m => console.info('[ASN]', m) }) {
  if (typeof caps?.touchKeyboard !== 'boolean') throw new Error('useNarrowChat 需要 caps.touchKeyboard（能力表沒傳到，窄版對話的 Enter 行為不能用猜的）')
  const friend = computed(() => (paneOnly.value !== '' ? mergedTabs.value.find(t => t.id === ui.active) ?? null : null))
  const pane = computed(() => (friend.value ? paneOf(friend.value.id) : null))
  const on = computed(() => paneOnly.value === 'chat' && friend.value !== null)
  const watching = computed(() => (on.value ? friend.value.id : undefined))
  const shaking = ref(false)
  let shakeTimer = null
  const shakeFor = id => {
    if (!isPhone || !on.value || friend.value.id !== id) return
    shaking.value = true
    clearTimeout(shakeTimer)
    shakeTimer = setTimeout(() => { shaking.value = false }, SHAKE_MS)
  }
  const stackClass = computed(() => (friend.value ? { 'm-chat': true, 'is-room': Boolean(friend.value.room), ...(shaking.value ? { shake: true } : {}) } : null))
  const usageBar = ref(readUsageBar())
  const setUsageBar = v => { usageBar.value = v !== false; writeUsageBar(usageBar.value) }
  const fixed = narrowChatPaneProps({ isPhone, touchKeyboard: caps.touchKeyboard })
  const dictApi = dict && sheetNav ? { ...dict, holdBack: createVoiceHold(sheetNav) } : dict
  const menuHold = sheetNav ? createSheetHold({ ...sheetNav, record: 'msgmenu' }) : null
  const narrowProps = computed(() => Object.freeze({ ...fixed, menuHold, ...NARROW_LIST_PANE_PROPS, speakApi: voice, dictApi, usageBar: usageBar.value, callApi: call }))
  const wideProps = isPhone ? Object.freeze({ ...widePhoneChatPaneProps(), menuHold, speakApi: voice, dictApi, callApi: call, agentApi: barApi }) : NO_PROPS
  const paneProps = computed(() => (paneOnly.value !== '' ? narrowProps.value : wideProps))
  const viewActive = id => (isPhone ? paneOnly.value !== 'list' && ui.active === id : null)

  const opsOpen = ref(false)
  const usageOpen = ref(false)
  const offlineOpen = ref(false)
  const urlsOpen = ref(false)

  const sheetTarget = computed(() => friend.value ?? (isPhone && paneOnly.value === '' ? mergedTabs.value.find(t => t.id === ui.active) ?? null : null))
  const sheetPane = computed(() => (sheetTarget.value ? paneOf(sheetTarget.value.id) : null))
  const usageAvailable = computed(() => !!sheetTarget.value && sheetTarget.value.room !== true)
  const usageRow = computed(() => (!usageBar.value && usageAvailable.value ? { label: USAGE_TEXT.sheetTitle } : null))
  const opsView = computed(() => narrowOpsView({ friend: friend.value, ctx: opsCtx.value, usage: usageRow.value, isPhone, selfNode: selfNode() || '' }))
  const hasOps = computed(() => narrowHasOps(opsView.value))
  const wake = computed(() => (friend.value ? headCallView(friend.value, opsCtx.value).kind === 'wake' : false))
  const term = computed(() => { const p = pane.value; return p && p.mSwitch ? { ...p.mToggle, on: p.remoteShown === true } : null })
  const offline = computed(() => (friend.value?.room ? offlineView(roomHeadList(friend.value)) : null))
  const headCall = computed(() => { const p = pane.value; return p ? { show: p.showCallBtn === true, displayOnly: p.displayOnly === true, disabled: p.callActive === true || (p.dictPhase ?? 'idle') !== 'idle' } : null })
  const startCall = () => pane.value?.startCall?.()
  const head = computed(() => (friend.value
    ? narrowHeadView({ friend: friend.value, skin: skin.value, askLine: askBox.value?.headLine ?? '', hasOps: hasOps.value, wake: wake.value, term: term.value, offline: offline.value, call: headCall.value })
    : null))
  const usageView = computed(() => (usageAvailable.value ? sheetPane.value?.usageV ?? null : null))
  const urlsView = computed(() => {
    const p = sheetPane.value
    const row = p?.keyRowShown === true ? p.urlRow : null
    return row?.kind === 'many' ? row : null
  })
  const urlsSheet = sheetNav
    ? bindSheetBack({ record: 'linkpick', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => urlsOpen.value, onBack: () => { urlsOpen.value = false } })
    : null
  const usageSheet = sheetNav
    ? bindSheetBack({ record: 'usage', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => usageOpen.value, onBack: () => closeUsage() })
    : null
  const offlineSheet = sheetNav
    ? bindSheetBack({ record: 'offline', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => offlineOpen.value, onBack: () => { offlineOpen.value = false } })
    : null
  const cardShown = () => (on.value ? cardView(friend.value.id) : null)
  let cardHeld = false
  const cardSheet = sheetNav
    ? bindSheetBack({ record: 'card-submit', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => cardShown() !== null, onBack: () => {
      if (!cardHeld) return
      cardHeld = false
      const c = cardShown()
      if (c && !c.busy) skipCard(friend.value.id, c.request.id)
      else if (c) void nextTick(holdCard)
    } })
    : null
  function holdCard() {
    if (!cardSheet || cardHeld || !cardShown()) return
    if (sheetNav.gate.busy()) { void sheetNav.gate.whenSettled().then(holdCard); return }
    cardHeld = cardSheet.open()
  }
  if (cardSheet) {
    watch(() => cardShown()?.request.id ?? '', now => { if (now) holdCard(); else cardHeld = false })
    watch(() => sheetNav.nav.sheet, s => { if (!s) void nextTick(holdCard) })
  }
  const viewerOpen = ref(false)
  let viewerId = ''
  const closeViewerPane = () => {
    const id = viewerId
    if (!id) return
    viewerId = ''
    viewerOpen.value = false
    paneOf(id)?.closeViewer?.()
  }
  const photoSheet = sheetNav
    ? bindSheetBack({
      record: 'photo', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => viewerOpen.value,
      onBack: () => { if (viewerOpen.value) closeViewerPane() },
    })
    : null
  const pushViewerRecord = () => {
    if (!photoSheet || viewerOpen.value || !viewerId || viewerId !== ui.active || paneOnly.value !== 'chat') return
    if (photoSheet.open()) { viewerOpen.value = true; return }
    if (sheetNav.gate.busy()) void sheetNav.gate.whenSettled().then(pushViewerRecord)
  }
  const onViewer = (id, open) => {
    if (open) {
      const prev = viewerId
      viewerId = id
      if (prev && prev !== id) paneOf(prev)?.closeViewer?.()
      pushViewerRecord()
      return
    }
    if (id !== viewerId) return
    viewerId = ''
    viewerOpen.value = false
  }
  watch(paneOnly, (v, prev) => {
    if (v === '') { viewerOpen.value = false; return }
    if (v === 'list' && prev === '') { closeViewerPane(); return }
    pushViewerRecord()
  })
  if (sheetNav) watch(() => sheetNav.nav.sheet, s => { if (!s) pushViewerRecord() })

  const opsSheet = sheetNav
    ? bindSheetBack({ record: 'ops', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => opsOpen.value, onBack: () => closeOps() })
    : null
  const openSheet = (sheet, show, ok) => {
    const id = sheetTarget.value?.id
    const still = () => sheetTarget.value?.id === id && ok()
    if (sheet) return sheet.openSoon(show, still)
    if (still()) show()
    return true
  }
  const openOps = () => void openSheet(opsSheet, () => {
    void refreshOpsCtx()
    opsOpen.value = true
  }, () => hasOps.value && !usageOpen.value)
  const closeOps = () => { opsOpen.value = false }
  function pickOps({ kind, key } = {}) {
    if (!opsOpen.value) return
    const f = friend.value
    closeOps()
    if (!f) return
    afterSheetRecord(sheetNav?.nav, 'ops', () => {
      if (kind === 'group') void openGroup(f.id, key)
      else if (kind === 'op') runOp(f, key)
      else if (kind === 'usage') openUsage()
    })
  }
  const wakeUp = () => { const f = friend.value; if (f) runOp(f, 'resume') }
  async function handover(id) {
    await open(id)
    await sheetNav?.gate.whenSettled()
    await nextTick()
    const f = friend.value
    if (!on.value || f?.id !== id) { log(`換班接手：${id} 的對話沒有打開，停在原處`); return }
    await refreshOpsCtx()
    if (opsView.value.rows.find(r => r.key === 'handover')?.ok) runOp(f, 'handover')
    else openOps()
  }
  const onNotice = n => { if (n.kind === 'context' && !caps.desktopToast) notifyToast(n, {}, { recordOnly: true }) }
  function toggleTerm() {
    const p = pane.value
    if (!p || !p.mSwitch) return
    if (p.remoteShown) p.showMsgs(); else p.showTerm()
  }
  const toggleOffline = () => {
    if (offlineOpen.value) { offlineOpen.value = false; return }
    openSheet(offlineSheet, () => { offlineOpen.value = true }, () => true)
  }
  function pickOffline(it) {
    if (!it?.key) return
    offlineOpen.value = false
    afterSheetRecord(sheetNav?.nav, 'offline', () => pane.value?.jumpMember?.(it.key))
  }
  const openUrls = () => void openSheet(urlsSheet, () => { urlsOpen.value = true }, () => !urlsOpen.value && !opsOpen.value && !usageOpen.value && !!urlsView.value)
  const closeUrls = () => { urlsOpen.value = false }
  function pickUrls(it) {
    if (!urlsOpen.value) return
    urlsOpen.value = false
    sheetPane.value?.openLogin?.(it)
  }
  const openUsage = () => {
    const ok = () => !usageOpen.value && !opsOpen.value && !!usageView.value
    const show = () => { usageOpen.value = true }
    if (!openSheet(usageSheet, show, ok) && ok() && paneOnly.value === '') show()
  }
  function closeUsage() {
    if (!usageOpen.value) return
    usageOpen.value = false
    sheetPane.value?.usageSinceReset?.()
  }
  const sinceUsage = () => sheetPane.value?.usageSince?.()
  watch(() => sheetTarget.value?.id, () => { usageOpen.value = false; urlsOpen.value = false })

  watch(watching, id => {
    if (viewerId && viewerId !== id && paneOnly.value !== '') closeViewerPane()
    pushViewerRecord()
    opsOpen.value = false
    usageOpen.value = false
    offlineOpen.value = false
    urlsOpen.value = false
    if (id) void refreshOpsCtx()
  })
  watch(usageView, v => { if (!v) usageOpen.value = false })
  watch(urlsView, v => { if (!v) urlsOpen.value = false })
  watch(() => [on.value || extraPhoneCss(), deviceCss()], ([whole, device]) => setNarrowPhoneCss(whole, undefined, device), { immediate: true, flush: 'sync' })
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    if (urlsOpen.value) closeUrls()
    else if (usageOpen.value) closeUsage()
    else if (opsOpen.value) closeOps()
    else offlineOpen.value = false
  })

  return {
    on, stackClass, shakeFor, friend, head, ops: opsView, paneProps, viewActive, usageBar, setUsageBar,
    opsOpen, usageOpen, offlineOpen, urlsOpen, usageView, urlsView, text: USAGE_TEXT,
    openOps, closeOps, pickOps, wake: wakeUp, handover, onNotice, toggleTerm, toggleOffline, pickOffline,
    openUsage, closeUsage, sinceUsage, openUrls, closeUrls, pickUrls, startCall, onViewer,
  }
}
