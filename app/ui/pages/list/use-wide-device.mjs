import { ref, computed, watch } from './boot.mjs'
import { wideDeviceKept, wideDeviceOnScreen, wideMeOnScreen } from '../../lib/settings/wide-device.mjs'

export function useWideDevice({ ui, paneOnly, view, deviceTree, tabId, catOf }) {
  const dev = ref('')
  const shown = computed(() => wideDeviceOnScreen({ paneOnly: paneOnly.value, view: view.value, active: ui.active, tabId, cat: catOf(), dev: dev.value }))
  const me = computed(() => wideMeOnScreen({ paneOnly: paneOnly.value, view: view.value, active: ui.active, tabId, cat: catOf() }))
  const kept = computed(() => wideDeviceKept({ tabs: ui.tabs, tabId, cat: catOf(), dev: dev.value, devices: deviceTree.value }))
  watch(() => dev.value !== '' && !kept.value, stale => { if (stale) dev.value = '' }, { flush: 'sync' })
  return { dev, shown, me }
}
