import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { repoRoot } from '../../../build/lib/root.mjs'

const SRC = 'app/src-tauri/src/'
const inventory = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app/test/golden/rust-zh-inventory-6688.json'), 'utf8')).entries
const baseline = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app/test/golden/rust-chinese-baseline.json'), 'utf8')).files

function ownerOf(rel, entries) {
  return entries.filter(e => rel.startsWith(e.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0] ?? null
}

function unregistered(files, entries) {
  const bad = []
  for (const file of Object.keys(files)) {
    if (!file.startsWith(SRC)) continue
    const rel = file.slice(SRC.length)
    if (!ownerOf(rel, entries)) bad.push(rel)
  }
  return bad.sort()
}

function staleEntries(files, entries) {
  return entries.filter(e => !Object.keys(files).some(f => f.startsWith(SRC + e.prefix))).map(e => e.prefix)
}

test('#6688 盤點清單形狀：排序、不重複、每筆都有分類與去處', () => {
  const prefixes = inventory.map(e => e.prefix)
  assert.deepEqual(prefixes, [...prefixes].sort())
  assert.equal(new Set(prefixes).size, prefixes.length)
  for (const e of inventory) {
    assert.ok(e.audience?.trim(), `${e.prefix} 沒分類`)
    assert.ok(e.destination?.trim(), `${e.prefix} 沒去處`)
    assert.ok(e.note?.trim(), `${e.prefix} 沒說明`)
    assert.ok(Number.isInteger(e.chineseLinesAtInventory) && e.chineseLinesAtInventory > 0, `${e.prefix} 盤點行數不對`)
  }
})

test('#6688 本單點名的區塊都在清單裡', () => {
  const prefixes = new Set(inventory.map(e => e.prefix))
  for (const block of ['bridge/engines/', 'agent_setup/', 'cli/', 'flags/', 'headless.rs', 'secret_remote/',
    'guard.rs', 'guard/', 'logging/', 'util/', 'statusline_restore.rs', 'paths/', 'ads.rs']) {
    assert.ok(prefixes.has(block), `${block} 不在盤點清單`)
  }
  // bridge/engines 那批要寫明經本機指令回畫面、經 partner_ops 送到別台
  const engines = inventory.find(e => e.prefix === 'bridge/engines/')
  assert.match(engines.note, /本機指令回畫面/)
  assert.match(engines.note, /partner_ops/)
  assert.match(engines.destination, /#3771/)
})

test('#6688 守門：含中文的最上層與 bridge 子模組都有登記，登記沒有消失的', () => {
  assert.deepEqual(unregistered(baseline, inventory), [])
  assert.deepEqual(staleEntries(baseline, inventory), [])
})

test('#6688 自證：新模組含中文沒登記會紅，登記了綠；登記的模組消失會紅', () => {
  const fake = { [`${SRC}newmod/foo.rs`]: 3, [`${SRC}bridge/newsub.rs`]: 2, [`${SRC}cli/send.rs`]: 5 }
  assert.deepEqual(unregistered(fake, inventory), ['bridge/newsub.rs', 'newmod/foo.rs'])
  const added = [...inventory,
    { prefix: 'newmod/', audience: '交給畫面', destination: '#3621', note: 'x', chineseLinesAtInventory: 3 },
    { prefix: 'bridge/newsub.rs', audience: '交給畫面', destination: '#3621', note: 'x', chineseLinesAtInventory: 2 }]
  assert.deepEqual(unregistered(fake, added), [])
  assert.deepEqual(staleEntries(fake, added).includes('ads.rs'), true)
  assert.equal(ownerOf('bridge/engines/acp.rs', inventory).prefix, 'bridge/engines/')
})
