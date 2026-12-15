import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTableAt } from '../smoke/lib/cdp-lib.mjs'
import { lastSeenText } from '../../ui/lib/device/device-replace.mjs'

const SMOKE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'smoke')
const START_SECOND = 54
const START_REAL = Date.UTC(2026, 11, 12, 15, 38, START_SECOND)

const Real = globalThis.Date
globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(START_REAL) } static now() { return START_REAL } }
let lib
try { lib = await import('../smoke/smoke-lib.mjs') } finally { globalThis.Date = Real }
const { SCENARIOS, smokeNowFrom, tableFor } = lib
const scenarioByName = new Map(SCENARIOS.map(s => [s.name, s]))

const sources = () => {
  const files = [...fs.readdirSync(path.join(SMOKE_DIR, 'probes')).map(f => path.join(SMOKE_DIR, 'probes', f)), ...fs.readdirSync(SMOKE_DIR).filter(f => /^smoke-.*\.mjs$/.test(f)).map(f => path.join(SMOKE_DIR, f))]
  return files.filter(f => f.endsWith('.mjs')).map(f => [path.relative(SMOKE_DIR, f), fs.readFileSync(f, 'utf8')])
}

const capturesClockAtLoad = line => /^(export )?const \w+ = /.test(line) && !line.includes('=>') && /\bDate\.now\(\)|new Date\(\)/.test(line) && !line.includes('SMOKE_NOW =')

test('#3550 list-replace-card：啟動在秒數 54，最後在線還是滿 3 天（用真的探測資料與真的畫面算法）', () => {
  const pageNow = smokeNowFrom(START_REAL)
  const table = makeTableAt({ tableFor, now: pageNow })(scenarioByName.get('list-replace-card'))
  const lastSeen = table.relay_device_replace_candidates.cards[0].candidates[0].last_seen
  assert.equal(lastSeenText(lastSeen, pageNow), '離線中 · 最後在線 3 天前')
})

test('#3550 探測與假資料檔不在載入時就把真時間算死（要在組表時才算，才跟得上假時鐘）', () => {
  const bad = sources().flatMap(([file, text]) => text.split('\n').flatMap((line, i) => (capturesClockAtLoad(line) ? [`${file}:${i + 1}`] : [])))
  assert.deepEqual(bad, [])
})

test('#3550 自證：抓得到載入時算死的寫法，函式裡才算的不抓', () => {
  assert.equal(capturesClockAtLoad('const NOW = Date.now()'), true)
  assert.equal(capturesClockAtLoad('export const X = new Date().toISOString()'), true)
  assert.equal(capturesClockAtLoad('const day = n => new Date(Date.now() - n).toISOString()'), false)
  assert.equal(capturesClockAtLoad('export const SMOKE_NOW = smokeNowFrom(Date.now())'), false)
})
