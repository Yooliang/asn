import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LEDGER_LIMITS, ledgerAdvance, ledgerCut, ledgerFill, ledgerHotRow, ledgerIntake, ledgerLetterPhase, ledgerLetterStep, ledgerLetters, ledgerOldDays, ledgerScan, ledgerWindow,
} from '../../ui/lib/link/inbox-ledger.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const V = JSON.parse(fs.readFileSync(path.join(root, 'shared/test-vectors/inbox-ledger.json'), 'utf8'))
const FNS = {
  hot_row: ledgerHotRow, scan: ledgerScan, intake: ledgerIntake, fill: ledgerFill, letter_step: ledgerLetterStep, letters: ledgerLetters, letter_phase: ledgerLetterPhase,
  advance: ledgerAdvance, window: ledgerWindow, cut: ledgerCut, old_days: ledgerOldDays,
}
const row = (seq, at_ms) => ({ v: 1, k: 'msg', seq, at_ms, msg: { from: 'p:x', body: '' }, per: {} })

test('#5162 共用向量：數字與向量檔一致，每一例的結果都對上', () => {
  assert.deepEqual({ ...LEDGER_LIMITS }, V.limits)
  assert.ok(V.cases.length >= 60)
  assert.deepEqual([...new Set(V.cases.map((c) => c.fn))].sort(), Object.keys(FNS).sort())
  for (const c of V.cases) assert.deepEqual(FNS[c.fn](c.in), c.out, `${c.fn}：${c.name}`)
})

test('#5162 單封狀態：領取、逾時、重試、終局一步一步對上', () => {
  for (const story of V.stories) {
    let letter = null
    story.steps.forEach((s, i) => {
      const got = ledgerLetterStep({ letter, event: s.event })
      assert.equal(got.refused ?? null, s.refused, `${story.name} 第 ${i + 1} 步`)
      letter = got.letter
      assert.equal(ledgerLetterPhase({ letter, now: s.now }).phase, s.phase, `${story.name} 第 ${i + 1} 步的狀態`)
    })
    assert.deepEqual(letter, story.final, story.name)
  }
})

test('#5162 熱檔超過五千則：多出來的從最舊的開始切，不等 7 天也不等落後的人', () => {
  const now = Date.parse('2026-12-24T00:00:00Z')
  const seat = { read_seq: 0, visible_from_seq: 0, cursor: { delivered_seq: 0, acked_seq: 0, acked_ahead: [] } }
  const rows = (n) => Array.from({ length: n }, (_, i) => row(i + 1, now))
  assert.equal(ledgerCut({ rows: rows(5000), seats: { 'p:a': seat }, now }).keep_from, null)
  assert.deepEqual(ledgerCut({ rows: rows(5002), seats: { 'p:a': seat }, now }), { ok: true, files: [{ day: '2026-12-24', from: 1, to: 2 }], keep_from: 3, lagging: [] })
})

test('#5162 剛加入就被點名、寫者還不知道他：補上他的格子之後照樣叫得到，水位不越過去', () => {
  const view = { seq: 51, at: '2026-12-24T00:00:00Z', from: 'u:1', body: '小乙請看' }
  const written = [row(50, 0), ledgerHotRow({ views: { 'p:甲': { ...view, for_me: false } } }).row]
  const seat = { read_seq: 50, visible_from_seq: 50, left_at_seq: null, cursor: { delivered_seq: 50, acked_seq: 50, acked_ahead: [] } }
  const ask = { letters: {}, member: 'p:乙', seat, last_seq: 51, now: 0 }
  assert.deepEqual(ledgerAdvance({ ...ask, rows: written }), { error: 'need_views', ranges: [[51, 51]] })
  assert.deepEqual(ledgerWindow({ ...ask, rows: written }), { error: 'need_views', ranges: [[51, 51]] })
  const got = [ledgerHotRow({ views: { 'p:乙': { ...view, for_me: true } } }).row]
  const { rows } = ledgerFill({ rows: written, member: 'p:乙', since: 50, got, last_seq: 51, full: false })
  assert.equal(ledgerAdvance({ ...ask, rows }).cursor.acked_seq, 50)
  assert.deepEqual(ledgerWindow({ ...ask, rows }).claim, [51])
  assert.equal(rows[1].per['p:甲'].for_me, false)
})
