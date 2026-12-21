import { setHost } from '../core/host.mjs'
import { bannerHost } from '../notice/banner-host.mjs'
import { pageScreen } from '../../shells/page-screen.mjs'
import * as config from '../../vendor/web-config.mjs'
import { createBackend } from './web-backend.mjs'
import { webSession } from './web-session.mjs'
import { createWebHost } from './web-host.mjs'
import { createSiteReleases } from './web-site.mjs'
import { createWebServices } from './web-services.mjs'

const backend = createBackend({ base: config.RELAY_URL, session: webSession })
const host = createWebHost({ backend, base: config.RELAY_URL, releases: createSiteReleases({ base: config.RELAY_URL, anon: config.ANON_KEY }) })
setHost(host)
if (typeof document !== 'undefined') createWebServices({ backend, session: webSession, base: config.RELAY_URL, anon: config.ANON_KEY, version: config.WEB_VERSION, screen: pageScreen, banner: bannerHost, emit: host.emit })
