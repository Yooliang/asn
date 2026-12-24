import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLE_DIR, bundleScripts, useBundled } from '../build/lib/bundle-scripts.mjs'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { GENERIC_FORBIDDEN } from '../build/lib/scan-names.mjs'
import { buildSite, readWithRef } from '../build/lib/site-build.mjs'
import { assertAllCollected, collectUiTemplates, loadVueTools, TEMPLATE_FILE, templatesScript, uncollectedLiterals } from '../build/lib/precompile-templates.mjs'
import { LIFF_VENDOR_FILE } from '../build/lib/vendor-files.mjs'
import { WEB_CONFIG_FILE, webConfigSource } from '../build/lib/web-config.mjs'
import { ANON_KEY, RELAY_URL } from '../shared/backend-config.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.join(here, 'dist')

export const LIFF_PAGE = 'pages/liff/liff.html'
export const LIFF_ENTRIES = Object.freeze(['pages/liff/liff.js'])
export const LIFF_CONFIG_FILE = 'liff-config.mjs'
export const LIFF_BASE_TAG = '<base href="/pages/liff/">'
export const LIFF_ID_RE = /^[0-9]{6,12}-[A-Za-z0-9]{6,12}$/
const VUE_FILE = 'vendor/vue.global.prod.js'
const VUE_TAG = `<script src="../../${VUE_FILE}"></script>`
const TEMPLATES_TAG = `<script src="../../${TEMPLATE_FILE}"></script>`
const WRITTEN_VENDOR = Object.freeze([LIFF_VENDOR_FILE, WEB_CONFIG_FILE, LIFF_CONFIG_FILE].map(f => `vendor/${f}`))
export const LIFF_FORBIDDEN = Object.freeze(GENERIC_FORBIDDEN.filter(r => r.label !== '站外網址'))

const IMPORT_RE = /^\s*(?:import\s+(?:[^'"]*?\sfrom\s+)?|export\s[^'"]*?\sfrom\s+)['"](\.{1,2}\/[^'"]+)['"]/gm

export const moduleGraph = (ui, entries = LIFF_ENTRIES) => {
  const seen = new Set()
  const queue = [...entries]
  while (queue.length) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    const file = path.join(ui, rel)
    if (WRITTEN_VENDOR.includes(rel)) continue
    if (!fs.existsSync(file)) throw new Error(`LINE 入口要用的模組不存在：${rel}`)
    seen.add(rel)
    for (const m of fs.readFileSync(file, 'utf8').matchAll(IMPORT_RE)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])))
  }
  return [...seen].sort()
}

const ASSET_RE = /<(?:link[^>]*\shref|img[^>]*\ssrc)="(\.{1,2}\/[^"]+)"/g
const CSS_URL_RE = /url\(\s*['"]?(\.{1,2}\/[^'")]+)['"]?\s*\)/g

export const pageAssets = (ui, page = LIFF_PAGE) => {
  const seen = new Set()
  const add = (from, ref) => {
    const rel = path.posix.normalize(path.posix.join(path.posix.dirname(from), ref.split(/[?#]/)[0]))
    if (seen.has(rel)) return
    if (!fs.existsSync(path.join(ui, rel))) throw new Error(`LINE 入口頁要用的檔不存在：${rel}`)
    seen.add(rel)
    if (rel.endsWith('.css')) for (const m of fs.readFileSync(path.join(ui, rel), 'utf8').matchAll(CSS_URL_RE)) add(rel, m[1])
  }
  for (const m of fs.readFileSync(path.join(ui, page), 'utf8').matchAll(ASSET_RE)) add(page, m[1])
  return [...seen].sort()
}

export const preparePage = html => {
  if (!html.includes(VUE_TAG)) throw new Error('liff.html 找不到載入 Vue 的那一行，預先編譯的樣板沒地方接')
  const head = /<head[^>]*>/i.exec(html)
  if (!head) throw new Error('liff.html 沒有 head')
  const at = head.index + head[0].length
  return `${html.slice(0, at)}\n${LIFF_BASE_TAG}${html.slice(at)}`.replace(VUE_TAG, `${VUE_TAG}\n${TEMPLATES_TAG}`)
}

export const liffConfigSource = liffId => `export const LIFF_ID = ${JSON.stringify(LIFF_ID_RE.test(liffId ?? '') ? liffId : '')}\n`

export const buildLiff = async ({ repo = repoRoot, out = DIST, ref = '', prep = true, liffId = process.env.ASN_LIFF_ID ?? '', log = console.log } = {}) => buildSite({
  repo, out, ref, prep, offsite: false,
  tmpName: 'asn-liff-',
  loadRules: async () => ({ renames: [], forbidden: LIFF_FORBIDDEN }),
  write: async ({ staging, built }) => {
    const ui = path.join(staging, 'app', 'ui')
    const modules = moduleGraph(ui)
    const { compiler, runtimeFile } = loadVueTools(repo)
    const { templates, failed } = collectUiTemplates({ ui, repo })
    assertAllCollected({ missing: uncollectedLiterals({ ui, templates }), failed })
    for (const rel of [...modules, ...pageAssets(ui)]) writeFileDeep(path.join(built, rel), fs.readFileSync(path.join(ui, rel)))
    writeFileDeep(path.join(built, LIFF_PAGE), preparePage(fs.readFileSync(path.join(ui, LIFF_PAGE), 'utf8')))
    writeFileDeep(path.join(built, TEMPLATE_FILE), templatesScript({ compiler, templates }))
    writeFileDeep(path.join(built, VUE_FILE), fs.readFileSync(runtimeFile))
    writeFileDeep(path.join(built, 'vendor', LIFF_CONFIG_FILE), liffConfigSource(liffId))
    writeFileDeep(path.join(built, 'vendor', LIFF_VENDOR_FILE), fs.readFileSync(path.join(ui, 'vendor', LIFF_VENDOR_FILE)))
    writeFileDeep(path.join(built, 'vendor', WEB_CONFIG_FILE), webConfigSource({ relayUrl: RELAY_URL, anonKey: ANON_KEY, version: JSON.parse(fs.readFileSync(path.join(staging, 'app', 'package.json'), 'utf8')).version }))
    bundleScripts({ repo, built, entries: { liff: LIFF_ENTRIES[0] } })
    const page = path.join(built, LIFF_PAGE)
    writeFileDeep(page, useBundled(fs.readFileSync(page, 'utf8'), [['liff.js', `../../${BUNDLE_DIR}/liff.js`]]))
    log(`LINE 入口：收了 ${modules.length} 個模組，預先編譯 ${templates.length} 份樣板`)
    return { modules: modules.length, templates: templates.length }
  },
})

if (isMainScript(import.meta.url)) {
  try {
    const { modules } = await buildLiff({ ref: readWithRef(process.argv.slice(2), 'node site_liff/build.mjs [--with <分支>]') })
    console.log(`建好了：${DIST}（${modules} 個模組）`)
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
