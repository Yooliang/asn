import { setHost } from '../core/host.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import * as config from '../../vendor/web-config.mjs'
import { createBackend } from './web-backend.mjs'
import { webSession } from './web-session.mjs'
import { createWebHost } from './web-host.mjs'
import { createSiteReleases } from './web-site.mjs'
import { createWebServices } from './web-services.mjs'
import { createWebView } from './web-view.mjs'
import { createWebLogin } from './web-login.mjs'
import { createIdleWatch } from './web-idle-watch.mjs'
import { browserPage } from '../../shells/web-page.mjs'
import { createWebTabs, tabScope } from './web-tabs.mjs'
import { setLookingTabs } from './web-looking.mjs'
import { stopIosFocusZoom } from '../../shells/ios-viewport.mjs'
import { cleanedChatUrl, takeChatLink } from './web-chat-link.mjs'
import { cleanedInviteUrl, createInviteBox, takeInviteLink } from './web-invite-link.mjs'
import { createWebDrafts } from './web-drafts.mjs'
import { setWebVault } from './web-ledger.mjs'
import { createWebVault } from './web-vault.mjs'
import { setDraftKeeper } from '../chat/draft-store.mjs'
import { takeOpenedOutside } from './in-app-browser.mjs'

const hooks = {}
const idle = typeof document === 'undefined' ? null : createIdleWatch({ session: webSession })
const backend = createBackend({ base: config.RELAY_URL, session: webSession, prepare: async action => { await idle?.check(); await hooks.login?.prepare(action) }, onSignedOut: (code, used) => hooks.login?.expireFromBackend(code, used), onPin: data => hooks.login?.pinFromBackend(data), uplink: () => hooks.services?.link.uplink() ?? null })
const login = typeof document === 'undefined' ? null : createWebLogin({ session: webSession, base: config.RELAY_URL, anon: config.ANON_KEY, fetchFn: (...a) => globalThis.fetch(...a), page: browserPage(), backend, idle, onLogout: () => hooks.drafts?.clear(), onEnd: () => { void hooks.vault?.wipe() } })
hooks.login = login
const tabs = typeof document === 'undefined' ? null : createWebTabs({ scope: () => tabScope(webSession) })
setLookingTabs(tabs)
if (login) {
  hooks.drafts = createWebDrafts({ storage: browserPage().session, owner: () => login.status().email })
  setDraftKeeper(hooks.drafts)
  hooks.vault = createWebVault({ ask: () => backend.call('web_ledger_key', { body: {} }) })
  setWebVault(hooks.vault)
}
const page = typeof document === 'undefined' ? null : browserPage()
const invites = createInviteBox({ storage: page?.session ?? null })
const latestWebVersion = async () => (await import(`/vendor/web-config.mjs?at=${Date.now()}`)).WEB_VERSION
const view = typeof document === 'undefined' ? null : createWebView({ backend, session: webSession, base: config.RELAY_URL, anon: config.ANON_KEY, emit: (name, payload) => host.emit(name, payload) })
const host = createWebHost({ backend, tabs, invites, view, auth: login, version: config.WEB_VERSION, latest: latestWebVersion, reload: () => globalThis.location.reload(), base: config.RELAY_URL, releases: createSiteReleases({ base: config.RELAY_URL, anon: config.ANON_KEY }) })
setHost(host)
idle?.start({ readMinutes: () => host.invoke('auth_web_idle_get'), lock: login.lock, opened: login.pinOpened })
if (typeof document !== 'undefined') hooks.services = createWebServices({ backend, session: webSession, base: config.RELAY_URL, anon: config.ANON_KEY, version: config.WEB_VERSION, screen: pageScreen, emit: host.emit, tabs })
if (page) {
  stopIosFocusZoom()
  page.onStorage(login.storageChanged)
  page.onOnline(login.networkBack)
  takeChatLink({ search: page.search(), storage: page.session, replace: () => page.clean(cleanedChatUrl({ pathname: page.pathname(), search: page.search(), hash: page.hash() }), page.state()) })
  takeInviteLink({ search: page.search(), box: invites, replace: () => page.clean(cleanedInviteUrl({ pathname: page.pathname(), search: page.search(), hash: page.hash() }), page.state()) })
  takeOpenedOutside({ search: page.search(), storage: page.session, replace: rest => page.clean(`${page.pathname()}${rest}${page.hash()}`, page.state()) })
}
