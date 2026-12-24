import { setHost } from '../core/host.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import * as config from '../../vendor/web-config.mjs'
import { createBackend } from './web-backend.mjs'
import { webSession } from './web-session.mjs'
import { createWebHost } from './web-host.mjs'
import { createSiteReleases } from './web-site.mjs'
import { createWebServices } from './web-services.mjs'
import { createWebLogin } from './web-login.mjs'
import { browserPage } from '../../shells/web-page.mjs'
import { cleanedChatUrl, takeChatLink } from './web-chat-link.mjs'
import { cleanedInviteUrl, createInviteBox, takeInviteLink } from './web-invite-link.mjs'
import { takeOpenedOutside } from './in-app-browser.mjs'

const hooks = {}
const backend = createBackend({ base: config.RELAY_URL, session: webSession, prepare: () => hooks.login?.prepare(), onSignedOut: () => hooks.login?.expireFromBackend() })
const login = typeof document === 'undefined' ? null : createWebLogin({ session: webSession, base: config.RELAY_URL, anon: config.ANON_KEY, fetchFn: (...a) => globalThis.fetch(...a), page: browserPage(), backend })
hooks.login = login
const page = typeof document === 'undefined' ? null : browserPage()
const invites = createInviteBox({ storage: page?.session ?? null })
const host = createWebHost({ invites, backend, auth: login, version: config.WEB_VERSION, base: config.RELAY_URL, releases: createSiteReleases({ base: config.RELAY_URL, anon: config.ANON_KEY }) })
setHost(host)
if (typeof document !== 'undefined') createWebServices({ backend, session: webSession, base: config.RELAY_URL, anon: config.ANON_KEY, version: config.WEB_VERSION, screen: pageScreen, emit: host.emit })
if (page) {
  takeChatLink({ search: page.search(), storage: page.session, replace: () => page.clean(cleanedChatUrl({ pathname: page.pathname(), search: page.search(), hash: page.hash() }), page.state()) })
  takeInviteLink({ search: page.search(), box: invites, replace: () => page.clean(cleanedInviteUrl({ pathname: page.pathname(), search: page.search(), hash: page.hash() }), page.state()) })
  takeOpenedOutside({ search: page.search(), storage: page.session, replace: rest => page.clean(`${page.pathname()}${rest}${page.hash()}`, page.state()) })
}
