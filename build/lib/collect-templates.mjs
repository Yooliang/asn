import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { listFiles } from './scan-files.mjs'

const SOURCE_DIRS = ['lib', 'parts']
const MAX_DEPTH = 6

const walk = (value, found, seen, depth) => {
  if (!value || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value) || depth > MAX_DEPTH) return
  seen.add(value)
  if (typeof value.template === 'string') found.add(value.template)
  for (const key of Object.keys(value)) {
    let child
    try { child = value[key] } catch { continue }
    walk(child, found, seen, depth + 1)
  }
}

const buildComponent = factory => {
  try { return factory(globalThis.Vue) } catch { return null }
}

export const modulesWithTemplates = ui => SOURCE_DIRS
  .flatMap(d => (fs.existsSync(path.join(ui, d)) ? listFiles(path.join(ui, d)) : []))
  .filter(f => f.endsWith('.mjs') && /\btemplate:|_TEMPLATE\b/.test(fs.readFileSync(f, 'utf8')))

export const collectTemplates = async ui => {
  const found = new Set()
  const seen = new Set()
  const failed = []
  for (const file of modulesWithTemplates(ui)) {
    try {
      const mod = await import(pathToFileURL(file).href)
      for (const value of Object.values(mod)) {
        walk(value, found, seen, 0)
        if (typeof value === 'function' && /\btemplate:/.test(Function.prototype.toString.call(value))) walk(buildComponent(value), found, seen, 0)
      }
    } catch (e) {
      failed.push(`${path.relative(ui, file)}：${String(e?.message ?? e).split('\n')[0]}`)
    }
  }
  return { templates: [...found], failed }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  globalThis.Vue = createRequire(path.resolve(process.argv[3]))('vue')
  const result = await collectTemplates(path.resolve(process.argv[2]))
  process.stdout.write(JSON.stringify(result), () => process.exit(0))
}
