import * as config from '../../vendor/web-config.mjs'
import { LIFF_ID } from '../../vendor/liff-config.mjs'
import liff from '../../vendor/liff.mjs'
import { setHost } from '../../lib/core/host.mjs'
import { createBackend } from '../../lib/web/web-backend.mjs'
import { webSession } from '../../lib/web/web-session.mjs'
import { createLiffLogin } from '../../lib/liff/liff-login.mjs'
import { createLiffHost } from '../../lib/liff/liff-host.mjs'
import { mountLiff } from '../../lib/liff/liff-boot.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { ChatPane } from '../../lib/chat/chatpane.mjs'
import { makePhotoApi } from '../../lib/core/tauri.mjs'
import { setNarrowPhoneCss } from '../../lib/settings/phone-css.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import { stopIosFocusZoom } from '../../shells/platform-attrs.mjs'

const backend = createBackend({ base: config.RELAY_URL, session: webSession })
const login = createLiffLogin({ sdk: liff, liffId: LIFF_ID, base: config.RELAY_URL, session: webSession })
const host = createLiffHost({ backend, login, base: config.RELAY_URL })
setHost(host)
installUiLog({ source: 'liff' })
const photo = makePhotoApi(host.invoke)
setNarrowPhoneCss(true)
stopIosFocusZoom()
mountLiff({ Vue: globalThis.Vue, login, hostCall: host.invoke, page: globalThis, parts: { 'chat-pane': ChatPane }, screen: pageScreen, photoApi: Object.freeze({ fetch: photo.fetch, save: photo.save }) })
