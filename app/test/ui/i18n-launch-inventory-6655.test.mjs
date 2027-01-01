import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { repoRoot } from '../../../build/lib/root.mjs'

const LAUNCH = 'app/src-tauri/src/launch/'
const inventory = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app/test/golden/launch-zh-inventory-6655.json'), 'utf8')).entries
const baseline = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app/test/golden/rust-chinese-baseline.json'), 'utf8')).files

function ownerOf(rel, entries) {
  return entries.filter(e => rel.startsWith(e.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0] ?? null
}

function unregistered(files, entries) {
  const bad = []
  for (const file of Object.keys(files)) {
    if (!file.startsWith(LAUNCH)) continue
    const rel = file.slice(LAUNCH.length)
    if (!ownerOf(rel, entries)) bad.push(rel)
  }
  return bad.sort()
}

function missingOnDisk(entries, exists) {
  return entries.filter(e => !exists(e.prefix)).map(e => e.prefix)
}

test('#6655 盤點清單形狀：排序、不重複、每筆都有分類與去處', () => {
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

test('#6655 本單點名的檔都在清單裡，分類與去處照單上寫的', () => {
  const byPrefix = new Map(inventory.map(e => [e.prefix, e]))
  for (const file of ['mod.rs', 'mux_watch.rs', 'screen_catalog.rs', 'term_reclaim.rs', 'win_term.rs',
    'mux_restart.rs', 'awaiting.rs', 'cwds.rs', 'mux_round.rs', 'cli_gate.rs']) {
    assert.ok(byPrefix.has(file), `${file} 不在盤點清單`)
  }
  assert.match(byPrefix.get('screen_catalog.rs').note, /stuck-screens\.mjs/)
  assert.match(byPrefix.get('screen_catalog.rs').destination, /畫面搬遷/)
  assert.match(byPrefix.get('mod.rs').destination, /#2402/)
  assert.equal(byPrefix.get('claude_screen/phone.rs').destination, '#3768')
  assert.equal(byPrefix.get('tasks.rs').destination, '#3616 白名單')
  const screen = inventory.filter(e => e.audience.startsWith('交給畫面'))
  assert.ok(screen.length >= 20, `交給畫面那一類只剩 ${screen.length} 檔`)
  assert.ok(screen.every(e => e.destination.includes('#3620') || e.destination.includes('#2402')))
})

test('#6655 守門：launch/ 含中文的檔都有登記，登記的檔都還在', () => {
  assert.deepEqual(unregistered(baseline, inventory), [])
  assert.deepEqual(missingOnDisk(inventory, p => fs.existsSync(path.join(repoRoot, LAUNCH, p))), [])
})

test('#6655 自證：launch/ 新檔含中文沒登記會紅，登記了綠；登記的檔消失會紅', () => {
  const fake = { [`${LAUNCH}newthing.rs`]: 3, [`${LAUNCH}term/open.rs`]: 29, [`${LAUNCH}cwds.rs`]: 13, 'app/src-tauri/src/cli/send.rs': 5 }
  assert.deepEqual(unregistered(fake, inventory), ['newthing.rs'])
  const added = [...inventory, { prefix: 'newthing.rs', audience: '交給畫面', destination: '#3620', note: 'x', chineseLinesAtInventory: 3 }]
  assert.deepEqual(unregistered(fake, added), [])
  assert.deepEqual(missingOnDisk(added, p => p !== 'cwds.rs'), ['cwds.rs'])
  assert.equal(ownerOf('term/open.rs', inventory).prefix, 'term/')
  assert.equal(ownerOf('mux/stuck.rs', inventory).prefix, 'mux/stuck.rs')
})
