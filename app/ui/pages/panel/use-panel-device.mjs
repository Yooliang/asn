import { useDevicePane } from '../../lib/device/use-device-pane.mjs'
import { setNarrowPhoneCss } from '../../lib/settings/phone-css.mjs'
import { normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { deviceListed } from '../../lib/settings/wide-device.mjs'

export function usePanelDevice({ kind, key, devices, openChat, rel, loadRel, api, visibility, doc = globalThis.document }) {
  const { ref, computed, watch, reactive } = globalThis.Vue
  const dev = ref('')
  const listed = computed(() => kind === 'setting' && deviceListed({ cat: normalizeCatKey(key.value), dev: dev.value, devices: devices.value }))
  const shown = computed(() => dev.value !== '' && listed.value)
  watch(() => dev.value !== '' && !listed.value, stale => { if (stale) dev.value = '' }, { flush: 'sync' })
  watch(shown, on => setNarrowPhoneCss(false, doc, on), { immediate: true, flush: 'sync' })
  const pane = useDevicePane({ panel: computed(() => ({ catKey: 'devices', dev: dev.value })), viewing: shown, deviceTree: devices, openChat, rel, loadRel, api, visibility })
  return reactive({ dev, shown, pane })
}
