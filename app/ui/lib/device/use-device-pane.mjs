import { updateApi } from '../core/tauri.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { pageVisibility } from '../../shells/page-visibility.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'
import { narrowDeviceOnScreen } from '../roster/narrow-settings.mjs'
import { useDeviceUpdate } from '../update/device-update.mjs'

export function useDevicePane({ panel, viewing, deviceTree, openChat, rel, feed, loadRel, playView, openPlay, remote = null, api = updateApi, canRemote = !isWeb, visibility = pageVisibility }) {
  const { computed, reactive } = globalThis.Vue
  const cur = computed(() => deviceTree.value.find(d => d.key === panel.value?.dev) ?? null)
  const onScreen = computed(() => narrowDeviceOnScreen(viewing.value, panel.value))
  const { devUpdate, pressDevUpdate } = useDeviceUpdate({ cur, onScreen, rel, feed, loadRel, remote, api, errorText: plainMessage, playView, openPlay, canRemote, visibility })
  return reactive({ devUpdate, pressDevUpdate, openBuddy: id => void openChat(id) })
}
