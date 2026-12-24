import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

test('畫面模組載入時不先把字查好：先查好的字換語言後不會跟著變', async () => {
  Error.stackTraceLimit = 40
  const early = new Set()
  const ref = value => ({ get value() {
    const at = new Error().stack.split('\n').find(l => l.includes('/app/ui/') && !l.includes('/i18n/'))
    early.add(/\/ui\/([^:]+:\d+)/.exec(at?.split('/app')[1] ?? '')?.[1] ?? String(at))
    return value
  } })
  globalThis.Vue = new Proxy({ ref }, { get: (o, k) => o[k] ?? (x => x) })
  const files = ['lib', 'parts', 'shells'].flatMap(d => walk(path.join(UI, d))).filter(f => f.endsWith('.mjs'))
  let loaded = 0
  for (const f of files) {
    try { await import(pathToFileURL(f)); loaded++ } catch (e) { assert.ok(/window|document|navigator|vendor|is not/.test(String(e?.message)), `${f}：${e?.message}`) }
  }
  assert.ok(loaded > files.length * 0.9, `只載入 ${loaded}／${files.length} 支`)
  assert.deepEqual([...early].sort(), [])
  ;(await import(pathToFileURL(path.join(UI, 'lib/i18n/t.mjs')))).t('common.cancel')
  assert.ok(early.size > 0, '抓得到查字')
})
