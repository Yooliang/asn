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
import { previewPage } from './lib/pages.mjs'
import { DEFAULT_TABLE, DEMO, SCREENS, VIEWS } from './lib/screens.mjs'

const webDir = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.join(webDir, 'dist')

// 冒煙零件從暫存的來源樹載入：假資料跟著要建的那一版畫面走
const loadParts = async staging => {
  const load = rel => import(pathToFileURL(path.join(staging, 'app', rel)).href)
  const [page, lib, shots, codes, saved, skin] = await Promise.all([
    load('test/smoke/lib/scenario-page.mjs'), load('test/smoke/smoke-lib.mjs'), load('test/smoke/shots/ui-shots-lib.mjs'),
    load('test/smoke/smoke-codes.mjs'), load('test/smoke/smoke-me.mjs'), load('ui/lib/settings/skin.mjs'),
  ])
  return { ...page, ...lib, ...shots, ...codes, ...saved, ...skin }
}

// 和冒煙的 scenarioSource 同一組合（假時鐘＋假後台），中間多一步：墊上預設回應、套這個狀態的替換
const tableFor = (parts, name, state) => {
  const base = { ...DEFAULT_TABLE, ...parts.tableAt({ name, state: state.state, page: state.page }), ...state.patch }
  // me：在假資料的本機存檔上再蓋幾個欄位（其他照情境原樣）
  const saved = state.me && parts.storeWithMe(base, { ...JSON.parse(base.store_load?.values?.me ?? '{}'), ...state.me })
  return parts.withTableCodes(saved ? { ...base, store_load: saved } : base)
}
const backendSource = (parts, name, state) => [parts.clockSource(parts.SMOKE_NOW), parts.injectSource(tableFor(parts, name, state))].join('\n')

const changed = (from, to) => Object.fromEntries(Object.keys(to).filter(k => k !== 'store_load' && JSON.stringify(from[k]) !== JSON.stringify(to[k])).map(k => [k, to[k] ?? null]))

// 畫面程式原樣搬過去；原本的 .html 不搬（沒有假後台打不開），每個狀態另寫一份副本
const copyUi = (ui, to) => {
  for (const file of listFiles(ui).filter(f => path.extname(f) !== '.html')) writeFileDeep(path.join(to, path.relative(ui, file)), fs.readFileSync(file))
}

// 寫一個狀態的假後台與頁面副本；回目錄頁要的資料
const writeState = ({ parts, ui, out, screen, state }) => {
  const name = `${screen.id}-${state.id}`
  const backend = backendSource(parts, name, state)
  writeFileDeep(path.join(out, 'app', 'fake', `${name}.js`), pageShimSource({ backend, steps: state.steps, skins: parts.SKINS }))
  const pageDir = path.posix.dirname(state.page)
  const page = `${pageDir}/p-${name}.html`
  const fakeSrc = path.posix.relative(pageDir, `fake/${name}.js`)
  writeFileDeep(path.join(out, 'app', page), previewPage(fs.readFileSync(path.join(ui, state.page), 'utf8'), fakeSrc))
  return { id: state.id, title: state.title, sketch: state.sketch, url: `app/${page}`, width: state.width, height: state.height }
}

const writeDemo = ({ parts, ui, out }) => {
  const screen = { id: 'demo' }
  const { url } = writeState({ parts, ui, out, screen, state: DEMO.base })
  const base = tableFor(parts, `${screen.id}-${DEMO.base.id}`, DEMO.base)
  const variantTable = v => tableFor(parts, `${screen.id}-${v.id}`, { ...DEMO.base, state: v.state ? { signedIn: true, ...v.state } : DEMO.base.state, patch: { ...DEMO.base.patch, ...v.patch } })
  const dataOf = (v, cmds) => Object.fromEntries(Object.entries(changed(base, variantTable(v))).filter(([cmd]) => cmds.includes(cmd)))
  const pages = DEMO.pages.map(({ cmds, variants, ...p }) => ({ ...p, variants: variants.map(({ title, see, gone, ...v }) => ({ id: v.id, title, see, gone, data: dataOf(v, cmds) })) }))
  return { url, pages }
}

const writeCatalog = ({ parts, out, screens, demo }) => {
  for (const f of fs.readdirSync(path.join(webDir, 'catalog'))) fs.copyFileSync(path.join(webDir, 'catalog', f), path.join(out, f))
  const skins = parts.SKINS.map(key => ({ key, label: parts.SKIN_LABEL[key] }))
  writeFileDeep(path.join(out, 'screens.js'), `export const SKINS = ${JSON.stringify(skins)}\nexport const VIEWS = ${JSON.stringify(VIEWS)}\nexport const SCREENS = ${JSON.stringify(screens, null, 1)}\nexport const DEMO = ${JSON.stringify(demo)}\n`)
}

export const buildPreview = async ({ repo = repoRoot, out = DIST, ref = '', prep = true, names = null, log = console.log } = {}) => buildSite({
  repo, out, ref, prep,
  tmpName: 'asn-web-',
  loadRules: async () => names ?? await loadNameRules({ log }),
  write: async ({ staging, built }) => {
    const parts = await loadParts(staging)
    const ui = path.join(staging, 'app', 'ui')
    copyUi(ui, path.join(built, 'app'))
    clearAdsIn(path.join(built, 'app'))
    const wanted = SCREENS.filter(s => !s.needs || fs.existsSync(path.join(ui, s.needs)))
    for (const s of SCREENS.filter(x => !wanted.includes(x))) log(`略過「${s.title}」：這一版畫面還沒有這個功能`)
    const screens = wanted.map(screen => ({ id: screen.id, title: screen.title, states: screen.states.map(state => writeState({ parts, ui, out: built, screen, state })) }))
    writeCatalog({ parts, out: built, screens, demo: writeDemo({ parts, ui, out: built }) })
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
