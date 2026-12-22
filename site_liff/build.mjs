import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { GENERIC_FORBIDDEN } from '../build/lib/scan-names.mjs'
import { buildSite, readWithRef } from '../build/lib/site-build.mjs'
import { LIFF_VENDOR_FILE } from '../build/lib/vendor-files.mjs'
import { WEB_CONFIG_FILE, webConfigSource } from '../build/lib/web-config.mjs'
import { ANON_KEY, RELAY_URL } from '../shared/backend-config.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.join(here, 'dist')

export const LIFF_ENTRIES = Object.freeze(['lib/liff/liff-entry.mjs', 'lib/liff/liff-host.mjs', 'lib/liff/liff-login.mjs'])
export const LIFF_FORBIDDEN = Object.freeze(GENERIC_FORBIDDEN.filter(r => r.label !== '站外網址'))

const IMPORT_RE = /^\s*(?:import\s+(?:[^'"]*?\sfrom\s+)?|export\s[^'"]*?\sfrom\s+)['"](\.{1,2}\/[^'"]+)['"]/gm

export const moduleGraph = (ui, entries = LIFF_ENTRIES) => {
  const seen = new Set()
  const queue = [...entries]
  while (queue.length) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    const file = path.join(ui, rel)
    if (!fs.existsSync(file)) throw new Error(`LINE 入口要用的模組不存在：${rel}`)
    seen.add(rel)
    for (const m of fs.readFileSync(file, 'utf8').matchAll(IMPORT_RE)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])))
  }
  return [...seen].sort()
}

export const buildLiff = async ({ repo = repoRoot, out = DIST, ref = '', prep = true, log = console.log } = {}) => buildSite({
  repo, out, ref, prep, offsite: false,
  tmpName: 'asn-liff-',
  loadRules: async () => ({ renames: [], forbidden: LIFF_FORBIDDEN }),
  write: async ({ staging, built }) => {
    const ui = path.join(staging, 'app', 'ui')
    const modules = moduleGraph(ui)
    for (const rel of modules) writeFileDeep(path.join(built, rel), fs.readFileSync(path.join(ui, rel)))
    writeFileDeep(path.join(built, 'vendor', LIFF_VENDOR_FILE), fs.readFileSync(path.join(ui, 'vendor', LIFF_VENDOR_FILE)))
    writeFileDeep(path.join(built, 'vendor', WEB_CONFIG_FILE), webConfigSource({ relayUrl: RELAY_URL, anonKey: ANON_KEY, version: JSON.parse(fs.readFileSync(path.join(staging, 'app', 'package.json'), 'utf8')).version }))
    log(`LINE 入口：收了 ${modules.length} 個模組`)
    return { modules: modules.length }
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
