import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { attachId, attachWorld, KEY, realPdf, realWebp, SIGNED } from './_attach-world.mjs'
import { pluginDir } from './_helpers.mjs'

const ROOM = ['--room', 'proj', '--as', '小真']
const readBack = (...ids) => () => [200, { messages: [{ seq: 43, body: 'x', attachments: ids.map(id => ({ id })) }], last_seq: 43 }]

async function inWorld(over, run) {
  const w = await attachWorld(over)
  try { await run(w) } finally { await w.close() }
}

test('#6359 room.mjs post --file：上傳全部成功才發言，帶 attachment_ids 與附件那幾行，發完讀回那一則核對', () => inWorld({ room_read: readBack(attachId(1), attachId(2)) }, async w => {
  const r = await w.run('room.mjs', 'post', ...ROOM, '--body', '@大家 請看', '--file', w.file('圖.webp', realWebp()), '--file', w.file('表.pdf', realPdf('x')))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(w.steps(), ['attach_init', 'PUT', 'attach_commit', 'attach_init', 'PUT', 'attach_commit', 'room_post', 'room_read'])
  assert.deepEqual(w.of('room_post')[0].body, { room: 'proj', body: '〔照片〕圖.webp\n〔檔案〕表.pdf\n@大家 請看', as_agent: '小真', attachment_ids: [attachId(1), attachId(2)] })
  assert.deepEqual(w.of('room_read')[0].query, { action: 'room_read', room: 'proj', as_agent: '小真', since: '42', limit: '1' }, '帶 since 才不會動到已讀')
  assert.match(r.stdout, /^posted seq=43 /)
  assert.ok(!(r.stdout + r.stderr).includes(SIGNED) && !(r.stdout + r.stderr).includes(KEY))
}))

test('#6359 room.mjs post：只有附件沒有內文發得出去；沒有附件時照舊，不送 attachment_ids 也不多讀一次', () => inWorld({ room_read: readBack(attachId(1)) }, async w => {
  const only = await w.run('room.mjs', 'post', ...ROOM, '--file', w.file('圖.webp', realWebp()))
  assert.equal(only.status, 0, only.stderr)
  assert.equal(w.of('room_post')[0].body.body, '〔照片〕圖.webp')
  const before = w.steps().length
  const plain = await w.run('room.mjs', 'post', ...ROOM, '--body', '你好')
  assert.equal(plain.status, 0, plain.stderr)
  assert.deepEqual(w.steps().slice(before), ['room_post'])
  assert.deepEqual(w.of('room_post')[1].body, { room: 'proj', body: '你好', as_agent: '小真' })
  const none = await w.run('room.mjs', 'post', ...ROOM)
  assert.equal(none.status, 1)
  assert.match(none.stderr, /內文空白/)
}))

test('#6359 room.mjs post --file：上傳失敗就不發言', () => inWorld({ attach_commit: (hit, n) => n === 2 ? [400, { error: 'unsupported_type' }] : [200, { ok: true, id: hit.body.id }] }, async w => {
  const r = await w.run('room.mjs', 'post', ...ROOM, '--body', 'x', '--file', w.file('a.txt', 'a'), '--file', w.file('b.txt', 'b'))
  assert.equal(r.status, 4)
  assert.match(r.stderr, /b\.txt：ASN 不收這種檔案/)
  assert.equal(w.of('room_post').length, 0)
}))

test('#6359 room.mjs post --file：後台回成功但附件沒附上，印出缺哪個檔、結束碼 5、不重發', async () => {
  for (const [over, why] of [
    [{ room_read: readBack(attachId(1)) }, /訊息已發出，但 b\.txt 沒附上。不要重發整則/],
    [{ room_read: () => [200, { messages: [{ seq: 43, body: 'x' }] }] }, /訊息已發出，但 a\.txt、b\.txt 沒附上/],
    [{ room_read: () => [200, { messages: [] }] }, /不確定附件有沒有附上（找不到第 43 則）。不要重發/],
    [{ room_read: () => [500, { error: 'internal' }] }, /訊息已發出，但讀不回來、不確定附件有沒有附上（room_read HTTP 500 internal）。不要重發/],
  ]) {
    await inWorld(over, async w => {
      const r = await w.run('room.mjs', 'post', ...ROOM, '--body', 'x', '--file', w.file('a.txt', 'a'), '--file', w.file('b.txt', 'b'))
      assert.equal(r.status, 5, r.stderr)
      assert.match(r.stdout, /^posted seq=43 /)
      assert.match(r.stderr, why)
      assert.equal(w.of('room_post').length, 1)
    })
  }
})

test('#6359 room.mjs：--file 只給 post 用，list 與 read 帶了直接說不支援', () => inWorld({}, async w => {
  const f = w.file('a.txt', 'a')
  for (const args of [['list', '--file', f], ['read', ...ROOM, '--file', f]]) {
    const r = await w.run('room.mjs', ...args)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /--file 只有發言（post）能用/)
  }
  assert.deepEqual(w.steps(), [])
}))

test('#6359 範本：附件上傳只有 lib.mjs 一份，別支不自己呼叫 attach_init', () => {
  const dir = path.join(pluginDir, 'node')
  assert.deepEqual(fs.readdirSync(dir).filter(f => fs.readFileSync(path.join(dir, f), 'utf8').includes('attach_init')), ['lib.mjs'])
})
