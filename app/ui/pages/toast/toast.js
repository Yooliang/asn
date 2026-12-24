import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { autoAvatarDataUrl, isAvatarDataUrl } from '../../lib/avatar/avatar.mjs'
import { currentAvatarStyle, loadAvatarStyle } from '../../lib/avatar/avatar-style.mjs'
import { toastView } from '../../lib/notice/toast-notify.mjs'
import { toastApi } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { followLang } from '../../lib/i18n/lang-choice.mjs'
installUiLog({ source: 'toast' })
followLang()

const { createApp } = Vue
await loadAvatarStyle(currentAvatarStyle())
const t = toastView(new URLSearchParams(location.search), { isAvatarDataUrl, autoAvatarDataUrl })

createApp({
  setup() {
    return { t, open: () => toastApi.click(t.cid) }
  },
}).mount('#app')
requestAnimationFrame(() => requestAnimationFrame(() => { toastApi.painted().catch(() => console.warn('[ASN]', '提示畫好回報失敗')) }))
blockContextMenu(document)
