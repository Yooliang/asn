import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { roomCursorStep, roomCursorPending, ROOM_ACK_MAX, ROOM_PENDING_MAX } from '../../ui/lib/link/room-cursor.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const V = JSON.parse(fs.readFileSync(path.join(root, 'shared/test-vectors/room-cursor.json'), 'utf8'))

test('#6869 共用向量：上限與向量檔一致，每一步的書籤、有沒有動、待處理清單都對上', () => {
  assert.deepEqual({ ack_max: ROOM_ACK_MAX, pending_max: ROOM_PENDING_MAX }, V.limits)
  assert.ok(V.cases.length >= 20)
  for (const c of V.cases) {
    let cursor = c.cursor
    let room = c.room
    c.steps.forEach((s, i) => {
      room = s.room ?? room
      const before = JSON.stringify(cursor)
      const got = roomCursorStep(cursor, room, s.event)
      assert.deepEqual(got, s.expect, `${c.name} 第 ${i + 1} 步`)
      if (got.ok) cursor = got.cursor
      else assert.equal(JSON.stringify(cursor), before, `${c.name} 第 ${i + 1} 步錯誤時書籤不動`)
      if (s.pending) assert.deepEqual(roomCursorPending(cursor, room, s.limit), { ok: true, seqs: s.pending }, `${c.name} 第 ${i + 1} 步待處理`)
    })
  }
})

test('#6869 向量涵蓋 2.6 節第 1、2、6、8 點與錯誤輸入', () => {
  const names = V.cases.map((c) => c.name).join('\n')
  for (const point of ['2.6 第 1 點', '2.6 第 2 點', '2.6 第 6 點', '2.6 第 8 點', '錯誤輸入']) assert.match(names, new RegExp(point))
})

test('#6869 壞的書籤、對話或確認一律回 bad_request，待處理清單也不回空清單充數', () => {
  assert.ok(V.bad.length >= 10)
  for (const b of V.bad) {
    assert.deepEqual(roomCursorStep(b.cursor, b.room, b.event), { error: 'bad_request' }, b.name)
    if (b.pending_bad) assert.deepEqual(roomCursorPending(b.cursor, b.room), { error: 'bad_request' }, `${b.name} 待處理`)
  }
})
