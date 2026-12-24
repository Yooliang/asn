import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs } from './js-import-guard-2105.mjs'

const guardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../ui')
let cached
export const tokenGuards = () => cached ??= new Map(fs.readdirSync(guardDir).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).sort().map(file => [file.slice(0, -'.test.mjs'.length), fs.readFileSync(path.join(guardDir, file), 'utf8')]))
export const importsFrom = (source, exit, module) => {
  const masked = lexJs(source).masked
  for (const m of masked.matchAll(/(?<![\w$.])import\s*(\{[^}]*\}|\*\s*as\s+[\w$]+)\s*from\s*(['"])( *)\2/g)) {
    const from = source.slice(m.index + m[0].length - 1 - m[3].length, m.index + m[0].length - 1)
    if (path.posix.basename(from) !== module + '.mjs') continue
    if (m[1].startsWith('*') || m[1].slice(1, -1).split(',').some(part => part.trim().split(/\s+/)[0] === exit)) return true
  }
  return false
}
export const bindsLocally = (source, exit) => {
  const { tokens } = lexJs(source), kept = []
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind === 'name' && tokens[i].value === 'import' && tokens[i - 1]?.value !== '.' && !['(', '.'].includes(tokens[i + 1]?.value)) {
      while (i < tokens.length && tokens[i].kind !== 'string') i++
      continue
    }
    kept.push(tokens[i])
  }
  return boundNames(kept).has(exit)
}
export const guardsImporting = (exit, module, guards = tokenGuards()) => [...guards].filter(([, source]) => source.includes(module) && importsFrom(source, exit, module)).map(([guard]) => guard)
export const strayLocals = (exit, allowed = [], guards = tokenGuards()) => [...guards].filter(([guard, source]) => !allowed.includes(guard) && bindsLocally(source, exit)).map(([guard]) => guard)
