import { narrowHeadView, narrowOpsView, narrowHasOps, narrowChatPaneProps } from '../../lib/roster/narrow-chat-view.mjs'
import { headCallView } from '../../lib/call/head-call.mjs'
import { offlineView } from '../../lib/rooms/group-offline.mjs'
import { USAGE_TEXT } from '../../lib/usage/usage-model.mjs'
import { readUsageBar, writeUsageBar } from '../../lib/usage/usage-pref.mjs'

const { computed, ref, watch } = Vue

export const NARROW_PHONE_CSS_ID = 'narrow-phone-css'
export const NARROW_PHONE_PAGE_CSS_ID = 'narrow-phone-page-css'

export const NARROW_LIST_PANE_PROPS = Object.freeze({ showBack: false, shotApi: null, voice: null })
const NO_PROPS = Object.freeze({})

export function setNarrowPhoneCss(on, doc = globalThis.document, deviceOnly = false) {
  const link = doc?.getElementById?.(NARROW_PHONE_CSS_ID)
  if (link) link.media = on || deviceOnly ? 'all' : 'not all'
  const page = doc?.getElementById?.(NARROW_PHONE_PAGE_CSS_ID)
  if (page) page.media = on ? 'all' : 'not all'
  return !!link
}

export function useNarrowChat({ ui, paneOnly, mergedTabs, skin, askBox, paneOf, opsCtx, refreshOpsCtx, runOp, openGroup, voice = null, isPhone = false, extraPhoneCss = () => false, deviceCss = () => false, selfNode = () => '' }) {
  const friend = computed(() => (paneOnly.value === 'chat' ? mergedTabs.value.find(t => t.id === ui.active) ?? null : null))
  const pane = computed(() => (friend.value ? paneOf(friend.value.id) : null))
  const on = computed(() => friend.value !== null)
  const stackClass = computed(() => (on.value ? { 'm-chat': true, 'is-room': Boolean(friend.value.room) } : null))
  const usageBar = ref(readUsageBar())
  const setUsageBar = v => { usageBar.value = v !== false; writeUsageBar(usageBar.value) }
  const fixed = narrowChatPaneProps({ isPhone })
  const narrowProps = computed(() => Object.freeze({ ...fixed, ...NARROW_LIST_PANE_PROPS, speakApi: voice, usageBar: usageBar.value }))
  const paneProps = computed(() => (paneOnly.value !== '' ? narrowProps.value : NO_PROPS))

  const opsOpen = ref(false)
  const usageOpen = ref(false)
  const offlineOpen = ref(false)

  const usageAvailable = computed(() => !!friend.value && friend.value.room !== true)
  const usageRow = computed(() => (!usageBar.value && usageAvailable.value ? { label: USAGE_TEXT.sheetTitle } : null))
  const opsView = computed(() => narrowOpsView({ friend: friend.value, ctx: opsCtx.value, usage: usageRow.value, isPhone, selfNode: selfNode() || '' }))
  const hasOps = computed(() => narrowHasOps(opsView.value))
  const wake = computed(() => (friend.value ? headCallView(friend.value, opsCtx.value).kind === 'wake' : false))
  const term = computed(() => { const p = pane.value; return p && p.mSwitch ? { ...p.mToggle, on: p.remoteShown === true } : null })
  const offline = computed(() => (friend.value?.room ? offlineView(friend.value.offline) : null))
  const head = computed(() => (friend.value
    ? narrowHeadView({ friend: friend.value, skin: skin.value, askLine: askBox.value?.headLine ?? '', hasOps: hasOps.value, wake: wake.value, term: term.value, offline: offline.value })
    : null))
  const usageView = computed(() => (usageAvailable.value ? pane.value?.usageV ?? null : null))

  const openOps = () => { if (!hasOps.value || usageOpen.value) return; void refreshOpsCtx(); opsOpen.value = true }
  const closeOps = () => { opsOpen.value = false }
  function pickOps({ kind, key } = {}) {
    const f = friend.value
    closeOps()
    if (!f) return
    if (kind === 'group') void openGroup(f.id, key)
    else if (kind === 'op') runOp(f, key)
    else if (kind === 'usage') openUsage()
  }
  const wakeUp = () => { const f = friend.value; if (f) runOp(f, 'resume') }
  function toggleTerm() {
    const p = pane.value
    if (!p || !p.mSwitch) return
    if (p.remoteShown) p.showMsgs(); else p.showTerm()
  }
  const toggleOffline = () => { offlineOpen.value = !offlineOpen.value }
  function pickOffline(it) {
    if (!it?.key) return
    offlineOpen.value = false
    pane.value?.jumpMember?.(it.key)
  }
  const openUsage = () => { if (usageView.value && !opsOpen.value) usageOpen.value = true }
  function closeUsage() {
    if (!usageOpen.value) return
    usageOpen.value = false
    pane.value?.usageSinceReset?.()
  }
  const sinceUsage = () => pane.value?.usageSince?.()
  const recalcUsage = () => pane.value?.usageRecalc?.()

  watch(() => friend.value?.id, () => {
    opsOpen.value = false
    usageOpen.value = false
    offlineOpen.value = false
    if (friend.value) void refreshOpsCtx()
  })
  watch(usageView, v => { if (!v) usageOpen.value = false })
  watch(() => [on.value || extraPhoneCss(), deviceCss()], ([whole, device]) => setNarrowPhoneCss(whole, undefined, device), { immediate: true, flush: 'sync' })
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    if (usageOpen.value) closeUsage()
    else if (opsOpen.value) closeOps()
    else offlineOpen.value = false
  })

  return {
    on, stackClass, friend, head, ops: opsView, paneProps, usageBar, setUsageBar,
    opsOpen, usageOpen, offlineOpen, usageView, text: USAGE_TEXT,
    openOps, closeOps, pickOps, wake: wakeUp, toggleTerm, toggleOffline, pickOffline,
    openUsage, closeUsage, sinceUsage, recalcUsage,
  }
}
