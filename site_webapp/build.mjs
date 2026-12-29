import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLE_DIR, bundleScripts, useBundled } from '../build/lib/bundle-scripts.mjs'
import { WEB_BOOT_SRC } from '../app/ui/lib/web/web-boot-tag.mjs'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { listFiles } from '../build/lib/scan-files.mjs'
import { GENERIC_FORBIDDEN } from '../build/lib/scan-names.mjs'
import { buildSite, readWithRef } from '../build/lib/site-build.mjs'
import { assertAllCollected, collectUiTemplates, loadVueTools, ROOT_RENDER_NAME, splitRoot, TEMPLATE_FILE, templatesScript, uncollectedLiterals } from '../build/lib/precompile-templates.mjs'
import { relayUrlSource } from '../build/lib/relay-url.mjs'
import { RELAY_URL_FILE } from '../build/lib/vendor-files.mjs'
import { ANON_KEY, RELAY_URL } from '../shared/backend-config.mjs'
import { WEB_CONFIG_FILE, webConfigSource } from '../build/lib/web-config.mjs'
import { insertWebBoot } from '../app/ui/lib/web/web-boot-tag.mjs'
import { insertWebBootFail } from '../app/ui/lib/web/web-boot-fail-tag.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.join(here, 'dist')

export const LEFT_OUT_PAGES = Object.freeze(['askpass', 'chat', 'liff', 'login', 'onboard', 'panel', 'quota-widget', 'setup-progress', 'shot', 'toast'])
export const LIST_PAGE = 'pages/list/list.html'
export const LIST_SCRIPT = 'pages/list/list.js'
export const VUE_FILE = 'vendor/vue.global.prod.js'
export const WEBAPP_FORBIDDEN = Object.freeze(GENERIC_FORBIDDEN.filter(r => r.label !== '站外網址'))

const ROOT_OPTION = 'const app = createApp({'
const VUE_TAG = '<script src="../../vendor/vue.global.prod.js"></script>'
const TEMPLATES_TAG = `<script src="../../${TEMPLATE_FILE}"></script>`
const ICON_SOURCE = 'site_official/public'
export const ICON_FILES = Object.freeze(['favicon.ico', 'img/favicon-32.png', 'img/apple-touch-icon.png'])
const TITLE_TAG = '<title>Agent Sync Network Messenger</title>'
const ICON_TAGS = [
  '<link rel="icon" href="/img/logo.svg" type="image/svg+xml">',
  '<link rel="icon" href="/img/favicon-32.png" type="image/png" sizes="32x32">',
  '<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">',
  '<meta name="apple-mobile-web-app-title" content="ASN">',
].join('\n')
const LIST_SCRIPT_TAG = '<script type="module" src="list.js"></script>'
const ROOT_SAFE_LIST_SCRIPT_TAG = `<script type="module" src="../../${LIST_SCRIPT}"></script>`

const APP_TAG = '<div id="app" class="win" v-cloak></div>'
const SPLASH_RE = /<div id="splash" role="status">.*?<\/div>\n?/
const BUNDLE_ENTRIES = Object.freeze({ boot: 'lib/web/web-boot.mjs', list: LIST_SCRIPT })

const SPLASH_STYLE = '<style>#app[v-cloak]~#splash{display:flex;position:fixed;inset:0;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--title-fg)}#splash img{width:72px;height:72px}</style>'

export const splashFirst = html => {
  const splash = SPLASH_RE.exec(html)?.[0]
  if (!splash || html.split(APP_TAG).length !== 2 || !html.includes('</head>')) throw new Error('list.html 找不到「啟動中」或根元素，載入時會整段空白')
  return html.replace(splash, '').replace(APP_TAG, `${APP_TAG}\n${splash.trim()}`).replace('</head>', `${SPLASH_STYLE}\n</head>`)
}

const leftOut = rel => {
  const parts = rel.split(path.sep)
  return parts[0] === 'pages' && LEFT_OUT_PAGES.includes(parts[1])
}

export const prepareListPage = html => {
  if (!html.includes(VUE_TAG)) throw new Error('list.html 找不到載入 Vue 的那一行，網頁版樣板沒地方接')
  if (html.split(LIST_SCRIPT_TAG).length !== 2) throw new Error('list.html 找不到唯一一行載入 list.js，根網址打開時接不上清單頁程式')
  if (!html.includes(TITLE_TAG)) throw new Error('list.html 找不到標題那一行，網頁版的分頁圖示沒地方接')
  const { inner, html: emptied } = splitRoot(html)
  return { rootTemplate: inner, html: insertWebBootFail(insertWebBoot(emptied.replace(TITLE_TAG, `${TITLE_TAG}\n${ICON_TAGS}`).replace(VUE_TAG, `${VUE_TAG}\n${TEMPLATES_TAG}`).replace(LIST_SCRIPT_TAG, ROOT_SAFE_LIST_SCRIPT_TAG))) }
}

export const prepareListScript = source => {
  if (source.split(ROOT_OPTION).length !== 2) throw new Error('list.js 找不到唯一的根元件宣告，網頁版接不上預先編譯的根畫面')
  return source.replace(ROOT_OPTION, `${ROOT_OPTION}\n  render: globalThis.${ROOT_RENDER_NAME},`)
}

const copyUi = (ui, to) => {
  for (const file of listFiles(ui)) {
    const rel = path.relative(ui, file)
    if (!leftOut(rel)) writeFileDeep(path.join(to, rel), fs.readFileSync(file))
  }
}

export const buildWebapp = async ({ repo = repoRoot, out = DIST, ref = '', prep = true, log = console.log } = {}) => buildSite({
  repo, out, ref, prep, offsite: false,
  tmpName: 'asn-webapp-',
  loadRules: async () => ({ renames: [], forbidden: WEBAPP_FORBIDDEN }),
  write: async ({ staging, built }) => {
    const ui = path.join(staging, 'app', 'ui')
    const { compiler, runtimeFile } = loadVueTools(repo)
    const { templates, failed } = collectUiTemplates({ ui, repo })
    const missing = uncollectedLiterals({ ui, templates })
    assertAllCollected({ missing, failed })
    const page = prepareListPage(fs.readFileSync(path.join(ui, LIST_PAGE), 'utf8'))
    copyUi(ui, built)
    for (const f of ICON_FILES) writeFileDeep(path.join(built, f), fs.readFileSync(path.join(repo, ICON_SOURCE, f)))
    writeFileDeep(path.join(built, LIST_PAGE), useBundled(splashFirst(page.html), [
      [WEB_BOOT_SRC, `../../${BUNDLE_DIR}/boot.js`],
      [`../../${LIST_SCRIPT}`, `../../${BUNDLE_DIR}/list.js`],
    ]))
    writeFileDeep(path.join(built, LIST_SCRIPT), prepareListScript(fs.readFileSync(path.join(ui, LIST_SCRIPT), 'utf8')))
    writeFileDeep(path.join(built, TEMPLATE_FILE), templatesScript({ compiler, templates, rootTemplate: page.rootTemplate }))
    writeFileDeep(path.join(built, VUE_FILE), fs.readFileSync(runtimeFile))
    writeFileDeep(path.join(built, 'vendor', RELAY_URL_FILE), relayUrlSource(RELAY_URL))
    writeFileDeep(path.join(built, 'vendor', WEB_CONFIG_FILE), webConfigSource({ relayUrl: RELAY_URL, anonKey: ANON_KEY, version: JSON.parse(fs.readFileSync(path.join(staging, 'app', 'package.json'), 'utf8')).version }))
    const files = await bundleScripts({ repo, built, entries: BUNDLE_ENTRIES })
    log(`網頁版程式：合成 ${files.length} 個檔`)
    log(`網頁版樣板：預先編譯 ${templates.length} 份加根畫面`)
    return { templates: templates.length }
  },
})

if (isMainScript(import.meta.url)) {
  try {
    const { templates } = await buildWebapp({ ref: readWithRef(process.argv.slice(2), 'node site_webapp/build.mjs [--with <分支>]') })
    console.log(`建好了：${DIST}（預先編譯樣板 ${templates + 1} 份）`)
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
