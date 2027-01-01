import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const cargo = readFileSync(new URL('../../src-tauri/Cargo.toml', import.meta.url), 'utf8')

function profile(toml, name) {
  const lines = toml.split(/\r?\n/)
  const at = lines.indexOf(`[profile.${name}]`)
  if (at < 0) return null
  const rest = lines.slice(at + 1)
  const end = rest.findIndex((line) => line.startsWith('['))
  return Object.fromEntries((end < 0 ? rest : rest.slice(0, end))
    .map((line) => line.match(/^([\w-]+)\s*=\s*(.+?)\s*$/))
    .filter(Boolean)
    .map(([, key, value]) => [key, value]))
}

test('#8935 編 Rust 測試要省記憶體：切成小塊、除錯資訊只留檔名行號', () => {
  assert.deepEqual(profile(cargo, 'test'), { debug: '"line-tables-only"', 'codegen-units': '256' })
})

test('#8935 發行版的編法不跟著測試改', () => {
  const release = profile(cargo, 'release')
  assert.equal(release['codegen-units'], '1')
  assert.equal(release.lto, 'true')
  assert.equal(release.debug, undefined)
})
