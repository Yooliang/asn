import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SKIP = new Set(['vendor', 'node_modules', 'target'])
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (!e.isDirectory()) return [p]
    return SKIP.has(e.name) ? [] : walk(p)
  })
}
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const GONE = ['partner_permission_prompt', 'partner_permission_answer', 'partner_permission_choose', 'term_view_active']

test('#5125 電腦舊權限彈框用的四個命令整個退場：後端沒有本體、沒有登記', () => {
  const rs = walk(path.join(root, 'src-tauri/src')).filter(f => f.endsWith('.rs'))
  assert.ok(rs.length > 300, '掃得到整個 src-tauri/src')
  const lib = read(path.join(root, 'src-tauri/src/lib.rs'))
  assert.match(lib, /tauri::generate_handler!\[/, '掃得到命令清單')
  assert.match(lib, /term_view_cmds::term_view_available/, '清單裡的鄰居還在，比對的是對的地方')
  for (const name of GONE) assert.doesNotMatch(lib, new RegExp(`\\b${name}\\b`), `lib.rs 不再登記 ${name}`)
  for (const f of rs) {
    const text = read(f)
    for (const name of GONE) assert.doesNotMatch(text, new RegExp(`fn ${name}\\b`), `${path.relative(root, f)} 不再有 ${name} 的本體`)
  }
})

test('#5125 前端也沒有人叫這四個命令', () => {
  const ui = walk(path.join(root, 'ui')).filter(f => /\.(mjs|js|html)$/.test(f))
  assert.ok(ui.length > 100, '掃得到整個 ui')
  for (const f of ui) {
    const text = read(f)
    for (const name of GONE) assert.ok(!text.includes(name), `${path.relative(root, f)} 還叫 ${name}`)
  }
})
