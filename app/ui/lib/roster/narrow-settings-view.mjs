import { ACCT_SETTING_KEYS } from '../mobile/mobile-settings.mjs'
import { acctPage, guidePage } from '../mobile/mobile-fourth.mjs'
import { GUIDES, guideByKey } from '../settings/guides.mjs'
import { acctTabOf } from '../mobile/mobile-acct.mjs'
import { narrowPanelProps, narrowSettingRows, narrowStepsBack } from './narrow-settings.mjs'

export function openNarrowCat(fourth, setSt, key) {
  if (!ACCT_SETTING_KEYS.includes(key)) return fourth.open({ kind: 'setting', cat: key })
  setSt.acctTab = acctTabOf(key)
  return fourth.open(acctPage())
}

export function useNarrowSettings({ fourth, st, setSt, summary, apply, wakeDevices, updateWaiting, phone = false, caps = null, settle = () => null, addFlow = null }) {
  const { computed, watch } = globalThis.Vue
  const ctx = () => ({ acctTab: setSt.acctTab, phone, caps })
  const page = computed(() => st.fourth?.page ?? null)
  const panel = computed(() => narrowPanelProps(page.value, ctx()))
  const rows = computed(() => narrowSettingRows(summary, ctx()))
  const seg = computed(() => page.value?.kind === 'acct' && !page.value.node)
  const acctTab = computed(() => setSt.acctTab)

  watch(() => panel.value?.catKey, key => { if (key === 'devices') wakeDevices() }, { flush: 'sync' })

  fourth.useStepBack?.(() => {
    const flow = addFlow?.state
    if (page.value?.kind !== 'acct' || page.value.node || setSt.acctTab !== 'devices' || !flow?.page) return false
    if (flow.busy) return true
    const fromAccounts = !!(flow.bind || flow.vendor)
    addFlow.leave()
    if (fromAccounts) setSt.acctTab = 'accounts'
    return true
  })

  const afterSettle = run => { const waiting = settle(); if (waiting) void waiting.then(run); else run() }
  const openCat = key => afterSettle(() => openNarrowCat(fourth, setSt, key))

  const setAcctTab = key => { setSt.acctTab = acctTabOf(key) }

  function dev(key) {
    if (page.value?.kind !== 'acct' || page.value.node === key) return
    if (key) fourth.pushLayer(acctPage(key)); else fourth.back()
  }

  function act(op, value) {
    if (op === 'open-update') return openCat('update')
    if (op === 'open-guide') return openGuides()
    if (op !== 'open-setting') return apply(op, value)
    if (ACCT_SETTING_KEYS.includes(value)) {
      if (page.value?.kind === 'acct' && !page.value.node) return setAcctTab(value)
      return openNarrowCat(fourth, setSt, value)
    }
    const next = { kind: 'setting', cat: String(value ?? '') }
    if (narrowStepsBack(page.value, next, ctx())) fourth.back(); else fourth.pushLayer(next)
  }

  const hasDot = key => key === 'update' && updateWaiting() === true

  const guides = GUIDES.map(({ key, title, sub }) => ({ key, title, sub }))
  const guideOpen = computed(() => {
    const guide = page.value?.kind === 'guide' ? guideByKey(page.value.guide) : null
    return guide ? { guide } : null
  })
  const openGuides = () => afterSettle(() => fourth.open(guidePage()))
  const pickGuide = key => fourth.pushLayer(guidePage(key))

  return { rows, panel, seg, acctTab, openCat, setAcctTab, dev, act, hasDot, guides, guideOpen, openGuides, pickGuide }
}
