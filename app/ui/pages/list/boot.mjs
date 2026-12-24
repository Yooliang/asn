import { applyPlatformAttrs, keepWebAttrs, stopIosFocusZoom } from '../../shells/platform-attrs.mjs'
import { attrs, isWeb } from '../../shells/current-shell.mjs'
import { invoke } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'

if (isWeb) keepWebAttrs(document.documentElement)
else applyPlatformAttrs(document.documentElement, attrs)
if (isWeb) stopIosFocusZoom()
installUiLog({ invoke })
export const { createApp, reactive, ref, computed, watch, nextTick, onBeforeUnmount } = Vue
