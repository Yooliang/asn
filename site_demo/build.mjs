import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { clearAdsIn } from '../build/lib/clear-ads.mjs'
import { listFiles } from '../build/lib/scan-files.mjs'
import { buildSite, readWithRef } from '../build/lib/site-build.mjs'
import { loadNameRules } from './lib/local-names.mjs'
import { pageShimSource } from './lib/page-shim.mjs'
import { previewPage, swapEntry } from './lib/pages.mjs'
import { LIFF_DEMO_ENTRY } from './lib/liff-page.mjs'
import { readRealRelease, withRealRelease } from './lib/real-release.mjs'
import { DEFAULT_TABLE, DEMO, SCREENS, VIEWS } from './lib/screens.mjs'

const webDir = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.join(webDir, 'dist')

const loadParts = async staging => {
  const load = rel => import(pathToFileURL(path.join(staging, 'app', rel)).href)
  const [page, lib, shots, codes, saved, skin, changelog] = await Promise.all([
    load('test/smoke/lib/scenario-page.mjs'), load('test/smoke/smoke-lib.mjs'), load('test/smoke/shots/ui-shots-lib.mjs'),
    load('test/smoke/smoke-codes.mjs'), load('test/smoke/smoke-me.mjs'), load('ui/lib/settings/skin.mjs'), load('ui/lib/update/changelog.mjs'),
  ])
  return { ...page, ...lib, ...shots, ...codes, ...saved, ...skin, ...changelog }
}

const tableFor = (parts, name, state) => {
  const base = { ...DEFAULT_TABLE, ...parts.tableAt({ name, state: state.state, page: state.page }), ...state.patch }
  const saved = state.me && parts.storeWithMe(base, { ...JSON.parse(base.store_load?.values?.me ?? '{}'), ...state.me })
  return withRealRelease(parts.withTableCodes(saved ? { ...base, store_load: saved } : base), parts.real)
}
const backendSource = (parts, name, state) => [parts.clockSource(parts.SMOKE_NOW), parts.injectSource(tableFor(parts, name, state))].join('\n')

const copyUi = (ui, to) => {
  for (const file of listFiles(ui).filter(f => path.extname(f) !== '.html')) writeFileDeep(path.join(to, path.relative(ui, file)), fs.readFileSync(file))
}

const writeState = ({ parts, ui, out, screen, state, scenario = false }) => {
  const name = `${screen.id}-${state.id}`
  const backend = backendSource(parts, name, state)
  writeFileDeep(path.join(out, 'app', 'fake', `${name}.js`), pageShimSource({ backend, steps: state.steps, skins: state.skin ? [] : parts.SKINS, scenario, web: state.web === true, route: state.route ?? null }))
  const pageDir = path.posix.dirname(state.page)
  const page = `${pageDir}/p-${name}.html`
  const fakeSrc = path.posix.relative(pageDir, `fake/${name}.js`)
  const html = fs.readFileSync(path.join(ui, state.page), 'utf8')
  const entered = state.entry ? swapEntry(html, state.entry.from, path.posix.relative(pageDir, state.entry.to)) : html
  writeFileDeep(path.join(out, 'app', page), previewPage(entered, fakeSrc, scenario || state.web ? path.posix.relative(pageDir, SCENARIO_ENTRY) : ''))
  return { id: state.id, title: state.title, sketch: state.sketch, url: `app/${page}`, width: state.width, height: state.height, skin: state.skin }
}

const SCENARIO_ENTRY = 'scenario.mjs'
const SCENARIO_ENTRY_SOURCE = `import { REFUSED_KEY } from '../scenarios.js'
import { host, setHost } from './lib/core/host.mjs'
import { WEB_SUPPORTED_COMMANDS } from './lib/web/web-commands.mjs'
import { webUnsupported } from './lib/web/web-errors.mjs'
import { clearRefusals, recordRefusal, scenarioHost } from './scenario-host.mjs'

if (window.__demoScenario === 'web') {
  const store = window.__demoRealStorage
  if (store) clearRefusals(store, REFUSED_KEY)
  setHost(scenarioHost(host, WEB_SUPPORTED_COMMANDS, webUnsupported, store ? (cmd, args) => recordRefusal(store, REFUSED_KEY, cmd, args) : null))
}
`

const LIFF_ENTRY_SOURCE = `import { host } from './lib/core/host.mjs'
import { makePhotoApi } from './lib/core/tauri.mjs'
import { mountLiff } from './lib/liff/liff-boot.mjs'
import { LIFF_PARTS } from './lib/liff/liff-parts.mjs'
import { LIFF_COMMANDS } from './lib/liff/liff-host.mjs'
import { setNarrowPhoneCss } from './lib/settings/phone-css.mjs'
import { webUnsupported } from './lib/web/web-errors.mjs'
import { pageScreen } from './shells/page-screen.mjs'
import { scenarioHost } from './scenario-host.mjs'
import { LIFF_ROUTE_KEY, memoryPage } from './liff-page.mjs'

const demo = scenarioHost(host, LIFF_COMMANDS, webUnsupported)
const photo = makePhotoApi(demo.invoke)
const login = Object.freeze({ boot: async () => ({ ok: true }), renew: async () => ({ ok: true }) })
setNarrowPhoneCss(true)
mountLiff({ Vue: window.Vue, login, hostCall: demo.invoke, page: memoryPage(window[LIFF_ROUTE_KEY]), parts: LIFF_PARTS, screen: pageScreen, photoApi: Object.freeze({ fetch: photo.fetch, save: photo.save }) })
`

const writeDemo = ({ parts, ui, out }) => {
  const { url } = writeState({ parts, ui, out, screen: { id: 'demo' }, state: DEMO, scenario: true })
  writeFileDeep(path.join(out, 'app', SCENARIO_ENTRY), SCENARIO_ENTRY_SOURCE)
  fs.copyFileSync(path.join(webDir, 'lib', 'scenario-host.mjs'), path.join(out, 'app', 'scenario-host.mjs'))
  return { url }
}

const writeLiffEntry = out => {
  writeFileDeep(path.join(out, 'app', LIFF_DEMO_ENTRY), LIFF_ENTRY_SOURCE)
  fs.copyFileSync(path.join(webDir, 'lib', 'liff-page.mjs'), path.join(out, 'app', 'liff-page.mjs'))
}

const writeCatalog = ({ parts, out, screens, demo }) => {
  for (const f of fs.readdirSync(path.join(webDir, 'catalog'))) fs.copyFileSync(path.join(webDir, 'catalog', f), path.join(out, f))
  const skins = parts.SKINS.map(key => ({ key, label: parts.SKIN_LABEL[key] }))
  fs.copyFileSync(path.join(webDir, 'lib', 'scenarios.mjs'), path.join(out, 'scenarios.js'))
  writeFileDeep(path.join(out, 'screens.js'), `export const SKINS = ${JSON.stringify(skins)}\nexport const VIEWS = ${JSON.stringify(VIEWS)}\nexport const SCREENS = ${JSON.stringify(screens, null, 1)}\nexport const DEMO = ${JSON.stringify(demo)}\n`)
}

export const buildPreview = async ({ repo = repoRoot, out = DIST, ref = '', prep = true, names = null, log = console.log } = {}) => buildSite({
  repo, out, ref, prep,
  tmpName: 'asn-web-',
  loadRules: async () => names ?? await loadNameRules({ log }),
  write: async ({ staging, built }) => {
    const parts = await loadParts(staging)
    parts.real = readRealRelease({ staging, parseChangelog: parts.parseChangelog })
    const ui = path.join(staging, 'app', 'ui')
    copyUi(ui, path.join(built, 'app'))
    clearAdsIn(path.join(built, 'app'))
    const wanted = SCREENS.filter(s => !s.needs || fs.existsSync(path.join(ui, s.needs)))
    for (const s of SCREENS.filter(x => !wanted.includes(x))) log(`略過「${s.title}」：這一版畫面還沒有這個功能`)
    const screens = wanted.map(screen => ({ id: screen.id, title: screen.title, states: screen.states.map(state => writeState({ parts, ui, out: built, screen, state })) }))
    writeCatalog({ parts, out: built, screens, demo: writeDemo({ parts, ui, out: built }) })
    writeLiffEntry(built)
    return { screens }
  },
})

if (isMainScript(import.meta.url)) {
  try {
    const { screens } = await buildPreview({ ref: readWithRef(process.argv.slice(2), 'node site_demo/build.mjs [--with <分支>]') })
    console.log(`建好了：${DIST}（${screens.length} 個畫面、${screens.reduce((n, s) => n + s.states.length, 0)} 個狀態）`)
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
