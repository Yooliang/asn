import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { listFiles } from './scan-files.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export const COMPILE_OPTIONS = Object.freeze({ mode: 'module', prefixIdentifiers: true, hoistStatic: true, cacheHandlers: true })
export const TEMPLATE_FILE = 'lib/web/web-templates.js'
export const ROOT_RENDER_NAME = 'ASN_ROOT_RENDER'
export const MISSING_TEMPLATE_TEXT = '網頁版沒有預先編譯這份畫面樣板'

export const loadVueTools = repo => {
  const req = createRequire(path.join(repo, 'app', 'package.json'))
  return {
    compiler: req('@vue/compiler-dom'),
    runtimeFile: path.join(path.dirname(req.resolve('vue/package.json')), 'dist', 'vue.runtime.global.prod.js'),
  }
}

export const collectUiTemplates = ({ ui, repo }) => {
  const out = execFileSync(process.execPath, [path.join(here, 'collect-templates.mjs'), ui, path.join(repo, 'app', 'package.json')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 })
  const { templates, failed } = JSON.parse(out)
  return { templates, failed }
}

const IMPORT_FROM_VUE = /^import \{([^}]*)\} from "vue"\s*$/m

export const functionSource = (compiler, template) => {
  const { code } = compiler.compile(template, { ...COMPILE_OPTIONS, onError: e => { throw e } })
  const names = IMPORT_FROM_VUE.exec(code)
  if (!names) throw new Error('樣板編出來沒有 vue 的匯入行，編譯輸出的形狀變了')
  const pulls = names[1].split(',').map(s => s.trim()).filter(Boolean).map(s => s.replace(/\s+as\s+/, ': ')).join(', ')
  const body = code.replace(IMPORT_FROM_VUE, '').replace(/^export function render/m, 'return function render')
  if (/\bexport\b|\bimport\b/.test(body.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, ''))) throw new Error('樣板編出來還有匯入或匯出，沒轉乾淨')
  return `(() => {\nconst { ${pulls} } = Vue\n${body}\n})()`
}

export const templatesScript = ({ compiler, templates, rootTemplate }) => {
  const rows = templates.map(t => `T.set(${JSON.stringify(t)}, ${functionSource(compiler, t)})`)
  const root = rootTemplate === undefined ? '' : `globalThis.${ROOT_RENDER_NAME} = ${functionSource(compiler, rootTemplate)}\n`
  return `(() => {
const T = new Map()
${rows.join('\n')}
Vue.registerRuntimeCompiler(template => {
  const render = T.get(template)
  if (!render) throw new Error(${JSON.stringify(MISSING_TEMPLATE_TEXT)})
  return render
})
${root}})()
`
}

export const assertAllCollected = ({ missing, failed }) => {
  if (missing.length || failed.length) throw new Error(`${MISSING_TEMPLATE_TEXT}，建置停下：\n${[...missing, ...failed].join('\n')}`)
}

export const splitRoot = (html, id = 'app') => {
  const open = new RegExp(`<div id="${id}"[^>]*>`).exec(html)
  if (!open) throw new Error(`頁面找不到 #${id}`)
  let depth = 1
  const tags = /<div\b|<\/div>/g
  tags.lastIndex = open.index + open[0].length
  let m
  while ((m = tags.exec(html))) {
    depth += m[0] === '</div>' ? -1 : 1
    if (!depth) {
      const from = open.index + open[0].length
      return { inner: html.slice(from, m.index), html: html.slice(0, from) + html.slice(m.index) }
    }
  }
  throw new Error(`#${id} 的結尾找不到`)
}

export const plainLiteralTemplates = source => {
  const found = []
  for (const m of source.matchAll(/\btemplate:\s*(`|'|")/g)) {
    const quote = m[1]
    let i = m.index + m[0].length
    let body = ''
    for (; i < source.length; i++) {
      const c = source[i]
      if (c === '\\') { body += c + source[++i]; continue }
      if (c === quote) break
      body += c
    }
    if (!body.includes('${')) found.push({ quote, body })
  }
  return found
}

export const uncollectedLiterals = ({ ui, templates }) => {
  const have = new Set(templates)
  const missing = []
  for (const file of listFiles(ui).filter(f => /\.(m?js)$/.test(f) && !f.split(path.sep).includes('vendor'))) {
    for (const { quote, body } of plainLiteralTemplates(fs.readFileSync(file, 'utf8'))) {
      const value = vm.runInNewContext(quote + body + quote)
      if (!have.has(value)) missing.push(`${path.relative(ui, file)}：${value.slice(0, 40).replace(/\s+/g, ' ')}`)
    }
  }
  return missing
}
