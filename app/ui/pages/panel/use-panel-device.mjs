import { useDevicePane } from '../../lib/device/use-device-pane.mjs'
import { authWant } from '../../lib/device/auth-jump.mjs'
import { setNarrowPhoneCss } from '../../lib/settings/phone-css.mjs'
import { normalizeCatKey } from '../../lib/settings/settings-cats.mjs'
import { deviceListed } from '../../lib/settings/wide-device.mjs'

export function usePanelDevice({ kind, key, devices, openChat, rel, feed, loadRel, remote, api, visibility, doc = globalThis.document }) {
  const { ref, computed, watch, reactive } = globalThis.Vue
  const dev = ref('')
  const listed = computed(() => kind === 'setting' && deviceListed({ cat: normalizeCatKey(key.value), dev: dev.value, devices: devices.value }))
  const shown = computed(() => dev.value !== '' && listed.value)
  watch(() => dev.value !== '' && !listed.value, stale => { if (stale) dev.value = '' }, { flush: 'sync' })
  const me = computed(() => kind === 'setting' && normalizeCatKey(key.value) === 'me')
  watch(() => shown.value || me.value, on => setNarrowPhoneCss(false, doc, on), { immediate: true, flush: 'sync' })
  const pane = useDevicePane({ panel: computed(() => ({ catKey: 'devices', dev: dev.value })), viewing: shown, deviceTree: devices, openChat, rel, feed, loadRel, remote, api, visibility })
  const wanted = ref('')
  const reachable = computed(() => wanted.value !== '' && kind === 'setting' && deviceListed({ cat: normalizeCatKey(key.value), dev: wanted.value, devices: devices.value }))
  watch(reachable, ok => {
    if (!ok) return
    authWant().wantedDevice = wanted.value
    dev.value = wanted.value
    wanted.value = ''
  }, { flush: 'sync' })
  const aim = node => { wanted.value = node || '' }
  return reactive({ dev, shown, pane, aim })
}
