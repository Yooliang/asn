import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'
import { GAP_END_MS, INPUT_EVENT, MAX_DATA_BYTES, MAX_PER_SEC, MAX_TOTAL_BYTES, MAX_TYPING, RESEND_CHECK_MS, RESEND_MS, createOutbox, splitChunks } from '../../ui/lib/web/web-view-input.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { openInput } from '../helpers/web-view-rig.mjs'

const te = new TextEncoder()
const s = { id: '11111111-2222-3333-4444-555555555555', dNode: 'web-1', tNode: 't', window: '小乙', scope: 'input', expiresS: 1_900_000_000 }
const NOW = 1_800_000_000_000
const zh = k => CATALOG[k]['zh-Hant']

async function inputKey() {
  const key = await c.deriveFromShared(globalThis.crypto.getRandomValues(new Uint8Array(32)), s, 'd', 't')
  return c.subKey(key, c.INPUT_KEY_LABEL)
}

const open = (ik, wire) => openInput(ik, s.id, wire)

test('#4406 太長的字切成幾段：不從字中間切，不把跳脫鍵切開，接回去一字不差', () => {
  assert.deepEqual(splitChunks('', 4), [])
  assert.deepEqual(splitChunks('abcdef', 4), ['abcd', 'ef'])
  assert.deepEqual(splitChunks('a中文', 4), ['a中', '文'])
  assert.deepEqual(splitChunks('abc\x1b[A', 4), ['abc', '\x1b[A'])
  assert.deepEqual(splitChunks('中', 2), ['中'])
  const long = '打字'.repeat(3000) + '\x1b[B'
  const parts = splitChunks(long, MAX_DATA_BYTES)
  assert.equal(parts.join(''), long)
  for (const p of parts) assert.ok(te.encode(p).length <= MAX_DATA_BYTES)
})

test('#4406 排一段字：序號接著編、加密後那台解得開，貼上帶記號', async () => {
  const ik = await inputKey()
  const ob = createOutbox(ik, s.id)
  const first = await ob.push('ls\r', false, NOW)
  const second = await ob.push('貼上的字', true, NOW)
  assert.equal(first.length + second.length, 2)
  assert.deepEqual(await open(ik, first[0]), { seq: 1, keys: { d: 'ls\r' } })
  assert.deepEqual(await open(ik, second[0]), { seq: 2, keys: { d: '貼上的字', p: true } })
  assert.equal(ob.waiting(), 2)
  const long = await ob.push('x'.repeat(MAX_DATA_BYTES + 1), false, NOW)
  assert.deepEqual((await Promise.all(long.map(w => open(ik, w)))).map(o => o.seq), [3, 4])
})

test('#4406 同時排兩段：序號不會撞', async () => {
  const ik = await inputKey()
  const ob = createOutbox(ik, s.id)
  const [a, b] = await Promise.all([ob.push('a', false, NOW), ob.push('b', false, NOW)])
  assert.deepEqual([(await open(ik, a[0])).seq, (await open(ik, b[0])).seq], [1, 2])
})

test('#4406 太快、太長、總量到上限、不是按鍵：整段不收，序號不動', async () => {
  const ik = await inputKey()
  const ob = createOutbox(ik, s.id)
  for (let i = 0; i < MAX_PER_SEC; i++) await ob.push('a', false, NOW)
  await assert.rejects(ob.push('b', false, NOW + 999), { message: zh('view_input.too_fast') })
  const next = await ob.push('c', false, NOW + 1000)
  assert.equal((await open(ik, next[0])).seq, MAX_PER_SEC + 1)
  await assert.rejects(ob.push('x'.repeat(MAX_DATA_BYTES * MAX_PER_SEC + 1), false, NOW + 5000), { message: zh('view_input.too_long') })
  await assert.rejects(ob.push('', false, NOW + 5000), { message: zh('view_input.empty') })
  await assert.rejects(ob.push('\x1b]52;c;eA==\x07', false, NOW + 5000), { message: zh('view_input.not_a_key') })
  await assert.rejects(ob.push('\u009b', false, NOW + 5000), { message: zh('view_input.not_a_key') })
  await assert.rejects(ob.push('x'.repeat(c.INPUT_CALL_MAX_BYTES + 1), false, NOW + 5000), { message: zh('view_input.call_too_long') })
  assert.equal(ob.waiting(), MAX_PER_SEC + 1, '被擋的那幾段沒排進等確認')
  const after = await ob.push('d', false, NOW + 6000)
  assert.equal((await open(ik, after[0])).seq, MAX_PER_SEC + 2, '被擋的那幾段沒用掉序號')
  const big = createOutbox(ik, s.id)
  const chunk = 'y'.repeat(200 * 1024)
  for (let i = 0; i < 5; i++) await big.push(chunk, false, NOW + i * 1000)
  await assert.rejects(big.push('y'.repeat(MAX_TOTAL_BYTES - 5 * chunk.length + 1), false, NOW + 9000), { message: zh('view_input.too_much') })
  await assert.rejects(big.push('y'.repeat(MAX_DATA_BYTES * MAX_PER_SEC + 1), false, NOW + 9000), { message: zh('view_input.too_much') }, '總量和太長都超過：先講總量，跟電腦端同順序')
  assert.equal(big.waiting(), 250)
  await big.push('y'.repeat(MAX_TOTAL_BYTES - 5 * chunk.length), false, NOW + 9000)
})

test('#4406 那台確認了就不補送；沒確認的一秒後再送，最舊的五秒還沒確認就算停住', async () => {
  const ik = await inputKey()
  const ob = createOutbox(ik, s.id)
  const [w1] = await ob.push('a', false, NOW)
  const [w2] = await ob.push('b', false, NOW)
  assert.deepEqual(ob.resend(NOW + RESEND_MS - 1), [])
  assert.deepEqual(ob.resend(NOW + RESEND_MS), [w1, w2])
  assert.deepEqual(ob.resend(NOW + RESEND_MS + 1), [], '剛補送過不再送')
  ob.ack(1)
  assert.equal(ob.waiting(), 1)
  assert.deepEqual(ob.resend(NOW + 2 * RESEND_MS), [w2])
  assert.equal(ob.stalled(NOW + GAP_END_MS), false)
  assert.equal(ob.stalled(NOW + GAP_END_MS + 1), true)
  ob.ack(2)
  assert.equal(ob.stalled(NOW + 60_000), false)
  assert.equal(ob.waiting(), 0)
})

test('#4406 打字的上限、時間與擋下的話，跟電腦端 Rust 一字不差', () => {
  const vi = readFileSync(new URL('../../src-tauri/src/view/view_input.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const num = name => Number(vi.match(new RegExp(`pub const ${name}: \\w+ = ([^;]+);`))[1].replace(/_/g, '').split('*').reduce((a, b) => a * Number(b.trim()), 1))
  assert.equal(num('MAX_DATA_BYTES'), MAX_DATA_BYTES)
  assert.equal(num('MAX_PER_SEC'), MAX_PER_SEC)
  assert.equal(num('MAX_TOTAL_BYTES'), MAX_TOTAL_BYTES)
  assert.equal(num('GAP_END_MS'), GAP_END_MS)
  assert.equal(num('RESEND_MS'), RESEND_MS)
  assert.equal(num('MAX_OPEN'), MAX_TYPING)
  assert.equal(vi.match(/pub const EVENT: &str = "([^"]+)"/)[1], INPUT_EVENT)
  for (const [k, name] of [['too_fast', 'TOO_FAST'], ['too_long', 'TOO_LONG'], ['too_much', 'TOO_MUCH'], ['too_many', 'TOO_MANY']]) assert.equal(zh(`view_input.${k}`), vi.match(new RegExp(`pub const ${name}: &str = "([^"]+)"`))[1], k)
  const vdi = readFileSync(new URL('../../src-tauri/src/view/view_d_input.rs', import.meta.url), 'utf8')
  assert.equal(zh('view_input.not_open'), vdi.match(/pub const NOT_OPEN: &str = "([^"]+)"/)[1])
  assert.equal(RESEND_CHECK_MS, Number(vdi.match(/from_millis\((\d+)\)/)[1]))
  assert.equal(zh('view_input.not_shown'), readFileSync(new URL('../../src-tauri/src/android/android.rs', import.meta.url), 'utf8').match(/const NOT_SHOWN: &str = "([^"]+)"/)[1])
  const tf = readFileSync(new URL('../../src-tauri/src/view/term_frame.rs', import.meta.url), 'utf8')
  for (const k of ['empty', 'not_a_key', 'call_too_long']) assert.ok(tf.includes(`"${zh(`view_input.${k}`)}"`), k)
})

test('#4406 加密出錯：這段不送、講白話、原因寫進記錄、序號不動', async () => {
  const logs = []
  const ob = createOutbox({ aes: null }, s.id, (...a) => logs.push(a.join(' ')))
  await assert.rejects(ob.push('a', false, NOW), { message: zh('view_input.not_sent') })
  assert.equal(ob.waiting(), 0)
  assert.ok(logs.some(l => l.includes('web input seal failed')), logs.join('\n'))
  const refused = []
  await assert.rejects(createOutbox(await inputKey(), s.id, (...a) => refused.push(a.join(' '))).push('\ud800', false, NOW), { message: zh('view_input.not_a_key') })
  assert.ok(refused.some(l => l.includes('bad_format')), '原本的代碼寫進記錄')
})
