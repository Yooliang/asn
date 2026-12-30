import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { rustProd } from '../helpers/rust-source-scan.mjs'
import { ROOT, loadVendors } from '../helpers/vendor-contract.mjs'

const { base } = loadVendors().contract
const DIRS = ['app/src-tauri/src', 'app/ui', 'plugins']
const TESTS = /(^|\/)tests?\/|(_tests?|\/tests?)\.rs$|\.test\.|(^|\/)test_|\/(vendor|node_modules|dist)\//
const TAKE = new RegExp(`\\b(?:api\\w*|call|post\\w*|request|run_helper|get)\\(\\s*(?:[\\w.]+,\\s*)?["'\\x60](${Object.keys(base.take).join('|')})(?=["'\\x60&?])`, 'g')
const SOCKET = /connect_async\(|ws_dial::dial\(|new (?:globalThis\.)?WebSocket\(|create_connection\(/

function takersOf(files) {
  const take = Object.fromEntries(Object.keys(base.take).map(k => [k, []]))
  const sockets = []
  for (const [file, text] of files) {
    for (const action of new Set([...text.matchAll(TAKE)].map(m => m[1]))) take[action].push(file)
    if (SOCKET.test(text)) sockets.push(file)
  }
  return { take, sockets }
}

const sources = DIRS.flatMap(dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(f => `${dir}/${f}`.replaceAll('\\', '/')))
  .filter(f => /\.(rs|mjs|js|ts|py)$/.test(f) && !TESTS.test(f)).sort()
  .map(f => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')])
  .map(([f, text]) => [f, f.endsWith('.rs') ? rustProd(text) : text])

const sorted = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort()]))

test('#1917 去後台拿信、拿指令，只有登記過的那幾支：各家不另寫收信或輪詢', () => {
  assert.deepEqual(sorted(takersOf(sources).take), sorted(base.take))
})

test('#1917 連到後台的連線只開在登記過的那幾支', () => {
  assert.deepEqual(takersOf(sources).sockets.sort(), [...base.sockets].sort())
})

test('#1917 某一家自己寫一支去拿信、拿指令或開連線，抓得到', () => {
  const own = takersOf([
    ['a.rs', 'let v = self.relay.api("partner_op_pending", None).await;'],
    ['b.rs', 'let v = relay\n    .api(\n        "inbox&tips=1", None)'],
    ['c.mjs', "await api('launch_pending')"],
    ['d.py', 'status, out = asn.api("room_read", config=config)'],
    ['e.mjs', 'const ws = new WebSocket(url)'],
    ['g.mjs', 'await api(`acct_switch_pending`)'],
    ['h.mjs', "await api('resume?since=1')"],
    ['i.rs', 'let (ws, _) = crate::ws_dial::dial(req).await?;'],
    ['f.rs', 'let list = "inbox"; fs::read("room_read.json")'],
  ])
  assert.deepEqual([own.take.partner_op_pending, own.take.inbox, own.take.launch_pending, own.take.room_read, own.take.acct_switch_pending, own.take.resume, own.sockets], [['a.rs'], ['b.rs'], ['c.mjs'], ['d.py'], ['g.mjs'], ['h.mjs'], ['e.mjs', 'i.rs']])
})
