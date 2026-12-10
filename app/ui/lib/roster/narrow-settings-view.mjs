import { ACCT_SETTING_KEYS } from '../mobile/mobile-settings.mjs'
import { acctPage } from '../mobile/mobile-fourth.mjs'
import { acctTabOf } from '../mobile/mobile-acct.mjs'
import { narrowPanelProps, narrowSettingRows, narrowStepsBack } from './narrow-settings.mjs'

export function useNarrowSettings({ fourth, st, setSt, summary, apply, wakeDevices, updateWaiting }) {
  const { computed, watch } = globalThis.Vue
  const ctx = () => ({ acctTab: setSt.acctTab })
  const page = computed(() => st.fourth?.page ?? null)
  const panel = computed(() => narrowPanelProps(page.value, ctx()))
  const rows = computed(() => narrowSettingRows(summary))
  const seg = computed(() => page.value?.kind === 'acct' && !page.value.node)
  const acctTab = computed(() => setSt.acctTab)

  watch(() => panel.value?.catKey, key => { if (key === 'devices') wakeDevices() }, { flush: 'sync' })

  function openCat(key) {
    if (!ACCT_SETTING_KEYS.includes(key)) { fourth.open({ kind: 'setting', cat: key }); return }
    setSt.acctTab = acctTabOf(key)
    fourth.open(acctPage())
  }

  const setAcctTab = key => { setSt.acctTab = acctTabOf(key) }

  function dev(key) {
    if (page.value?.kind !== 'acct' || page.value.node === key) return
    if (key) fourth.pushLayer(acctPage(key)); else fourth.back()
  }

  function act(op, value) {
    if (op === 'open-update') return openCat('update')
    if (op !== 'open-setting') return apply(op, value)
    const next = { kind: 'setting', cat: String(value ?? '') }
    if (narrowStepsBack(page.value, next)) fourth.back(); else fourth.pushLayer(next)
  }

  const hasDot = key => key === 'update' && updateWaiting() === true

  return { rows, panel, seg, acctTab, openCat, setAcctTab, dev, act, hasDot }
}
