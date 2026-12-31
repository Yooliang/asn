import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rustProd } from './rust-source-scan.mjs'

const SRC = fileURLToPath(new URL('../../src-tauri/src/', import.meta.url))
const USED_BY_BRIDGE = /^(bridge|launch|accounts|quota|view|mailroom|relay|vendors|device|agent_tools|agent_setup)\/.*\.rs$|^relay\.rs$/
const TEST_FILE = /tests?\.rs$|(^|\/)tests\//
const STARTS = /\b((?:[a-z_0-9]+::)*(?:[a-z_0-9]*(?:_loop|_poller)|start|start_[a-z_0-9]+|spawn_(?!blocking)[a-z_0-9]+|[a-z_0-9]+_(?:on|at|in)_(?:start|startup|background)|on_start|auto_install[a-z_0-9]*|run_(?:real|live|remote[a-z_0-9]*)|send_via|poll_handoff|repair_autostart))\b(?!\s*:)/g

export const read = f => rustProd(fs.readFileSync(SRC + f, 'utf8').replace(/\r\n/g, '\n'))

export function branchesOf(text) {
  return [...text.matchAll(/#!?\[cfg\([^\n]*feature\s*=\s*"gui"[^\n]*|cfg!\([^\n]*feature\s*=\s*"gui"/g)].filter(m => !/^#!?\[cfg\((?:all\()?test\b/.test(m[0])).length
}

export function modulesOf(lib) {
  return [...lib.matchAll(/((?:#\[[^\n]*\]\s*)+)(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/g)].filter(m => /cfg\([^\n]*"gui"/.test(m[1]) && !/cfg\(test\)|cfg\(all\(test/.test(m[1]) && m[2] !== 'tests').map(m => m[2])
}

export function startupOf(text) {
  return [...new Set([...text.matchAll(STARTS)].map(m => m[1].replace(/^crate::/, '')))]
}

export function scan() {
  const branches = {}
  for (const f of fs.readdirSync(SRC, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => USED_BY_BRIDGE.test(f) && !TEST_FILE.test(f)).sort()) {
    const n = branchesOf(read(f))
    if (n) branches[f] = n
  }
  const lib = read('lib.rs')
  const body = lib.slice(lib.search(/\bfn run\(/))
  return { branches, modules: modulesOf(lib).sort(), startup: startupOf(read('lib/setup.rs') + body).sort() }
}
