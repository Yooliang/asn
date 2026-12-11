import { computed } from './boot.mjs'
import { updateApi } from '../../lib/core/tauri.mjs'
import { pageVisibility } from '../../shells/page-visibility.mjs'
import { plainMessage } from '../../lib/notice/plain-errors.mjs'
import { narrowDeviceOnScreen } from '../../lib/roster/narrow-settings.mjs'
import { useDeviceUpdate } from '../../lib/update/device-update.mjs'
import { releases, reloadReleases } from './startup-prefs.mjs'

export function useNarrowDevice({ panel, viewing, deviceTree, openChat }) {
  const cur = computed(() => deviceTree.value.find(d => d.key === panel.value?.dev) ?? null)
  const onScreen = computed(() => narrowDeviceOnScreen(viewing.value, panel.value))
  const { devUpdate, pressDevUpdate } = useDeviceUpdate({ cur, onScreen, rel: releases, loadRel: () => reloadReleases(), api: updateApi, errorText: plainMessage, visibility: pageVisibility })
  return { devUpdate, pressDevUpdate, openBuddy: id => void openChat(id) }
}
