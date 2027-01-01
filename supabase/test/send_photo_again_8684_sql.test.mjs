import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { world, skip, id, phone, post, PC } from './_retry_world.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const row = async (w, sql, args) => (await w.db.query(sql, args)).rows[0]
const count = async (w, body) => (await row(w, 'select (select count(*) from relay.messages where body = $1)::int + (select count(*) from relay.room_messages where body = $1)::int n', [body])).n

const letter = (body, x = {}) => post(phone, { to_node: PC, to_agent: 'p01', body, attachment_ids: [id(13)], client_id: id(777), from_agent: '我的手機', ...x })
async function whileFirstWrites(w, first) {
  const real = w.backend.rpc
  let done = null
  w.backend.rpc = async (fn, args) => {
    const r = await real(fn, args)
    if (fn === 'asn_relay_send_lookup' && !done) { done = w.call('send', first); await done }
    return r
  }
  const second = await w.call('send', letter('看附件'))
  w.backend.rpc = real
  return { first: await done, second }
}

for (const [store, pairs, bound] of [['信件表', false, 'message_id = $2'], ['兩人聊天室', true, '(room_id, room_seq) = (select l.room_id, l.seq from relay.dm_legacy_ids l where l.legacy_id = $2)']]) {
  test(`#8684 帶附件的信第一次還在寫就再送一次（寫進${store}）：回第一次那封，不說附件有問題，只寄一封`, { skip }, async () => {
    const w = await world({ pairs })
    await w.db.exec(`update relay.attachments set status = 'ready' where id = '${id(13)}'`)
    const { first, second } = await whileFirstWrites(w, letter('看附件'))
    const { id: mail, room, seq } = first.body
    assert.equal(/^dm-/.test(room ?? '') && seq > 0, pairs, '寫進聊天室才帶房間和序號')
    assert.deepEqual([first.status, second.status, second.body], [200, 200, pairs ? { id: mail, room, seq } : { id: mail }])
    assert.equal(await count(w, '看附件'), 1)
    assert.equal((await row(w, `select ${bound} as same from relay.attachments where id = $1`, [id(13), first.body.id])).same, true)
    assert.equal(second.sent.filter(x => String(x.body).includes('bell-pc')).length, 1, '兩次合起來只敲一次門鈴')
  })
}

test('#8684 附件真的已經用在別封信：照舊說附件有問題，不寄出', { skip }, async () => {
  const w = await world()
  await w.db.exec(`update relay.attachments set status = 'ready' where id = '${id(13)}'`)
  const { first, second } = await whileFirstWrites(w, letter('別封', { client_id: id(778) }))
  assert.deepEqual([first.status, second.status, second.body], [200, 400, { error: 'bad_attachment' }])
  assert.equal(await count(w, '看附件'), 0)
  assert.equal((await w.call('send', letter('看附件', { client_id: undefined }))).status, 400)
})

const chunk = (name, data) => {
  const head = Buffer.alloc(8)
  head.write(name, 0, 'ascii')
  head.writeUInt32LE(data.length, 4)
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)])
}
const webp = (...chunks) => {
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]), head = Buffer.alloc(8)
  head.write('RIFF')
  head.writeUInt32LE(body.length, 4)
  return new Uint8Array(Buffer.concat([head, body]))
}
const CANVAS = Buffer.from([8, 0, 0, 0, 15, 0, 0, 15, 0, 0]), PIXELS = chunk('VP8 ', Buffer.alloc(44, 1))
const PHOTO = webp(chunk('VP8X', CANVAS), PIXELS, chunk('EXIF', Buffer.alloc(150, 2)))
const CLEAN = webp(chunk('VP8X', Buffer.alloc(10).fill(CANVAS.subarray(1), 1)), PIXELS)

async function upload(bytes, stored = bytes) {
  const w = await world(), files = w.files
  Object.assign(w.backend.storage, {
    info: async p => files.has(p) ? { data: { size: files.get(p).length, contentType: 'image/webp' }, error: null } : { data: null, error: 'missing' },
    upload: async (p, b) => { files.set(p, new Uint8Array(b)); return { error: null } },
    remove: async ps => { ps.forEach(p => files.delete(p)); return { error: null } },
  })
  const { id: photo } = await w.ok('attach_init', post(phone, { kind: 'image', mime: 'image/webp', name: 'a.webp', bytes: bytes.length, sha256: 'a'.repeat(64) }))
  const { path } = await row(w, 'select storage_path path from relay.attachments where id = $1', [photo])
  files.set(path, stored)
  return { w, path, files, commit: () => w.call('attach_commit', post(phone, { id: photo })), saved: () => row(w, 'select status, bytes, sha256 from relay.attachments where id = $1', [photo]) }
}
const once = (on, key, fail) => {
  const real = on[key]
  on[key] = async (...args) => {
    const r = await fail(real, args)
    if (r === undefined) return real(...args)
    on[key] = real
    return r
  }
}
const DOWN = { data: null, error: { code: '08006', message: 'connection failure' } }
const marking = args => args[0] === 'asn_relay_attach_commit' && args[1].p_bytes !== null

for (const [what, broken] of [
  ['記帳沒做到', w => once(w.backend, 'rpc', async (_, args) => marking(args) ? DOWN : undefined)],
  ['記好了但回應斷掉', w => once(w.backend, 'rpc', async (real, args) => { if (marking(args)) { await real(...args); return DOWN } })],
  ['寫回沒做到', w => once(w.backend.storage, 'upload', async () => ({ error: 'timeout' }))],
  ['寫好了但回應斷掉', w => once(w.backend.storage, 'upload', async (real, args) => { await real(...args); return { error: 'timeout' } })],
  ['讀不到檔', w => once(w.backend.storage, 'download', async () => ({ data: null, error: 'timeout' }))],
]) test(`#8684 照片清掉拍攝資訊時${what}：再試一次就好，照片還在、是清過的`, { skip }, async () => {
  const t = await upload(PHOTO)
  broken(t.w)
  assert.equal((await t.commit()).status, 500)
  const again = await t.commit()
  assert.deepEqual([again.status, again.body.ok], [200, true], JSON.stringify(again.body))
  assert.deepEqual([...t.files.get(t.path)], [...CLEAN])
  assert.deepEqual(await t.saved(), { status: 'ready', bytes: CLEAN.length, sha256: null })
})

const cut = PHOTO.subarray(0, PHOTO.length - 158)
for (const [what, stored] of [['沒傳完，剛好斷在拍攝資訊前面', cut], ['比申報的大', webp(PIXELS, chunk('VP8 ', Buffer.alloc(400, 3)))], ['沒傳完，斷在影像中間', PHOTO.subarray(0, 60)]]) test(`#8684 大小真的不符照舊退回、刪檔：${what}`, { skip }, async () => {
  const t = await upload(PHOTO, stored)
  const r = await t.commit()
  assert.deepEqual([r.status, r.body.error], [400, 'size_mismatch'])
  assert.equal(t.files.has(t.path), false)
  assert.equal((await t.saved()).status, 'expired')
})

test('#8684 後台函式還沒更新時：一次成功的照舊成功，真的不符的照舊退回', { skip }, async () => {
  const old = runnable(readMigration('../rollback/20261228684300_attach_peek_bytes_down.sql'))
  const good = await upload(PHOTO)
  await good.w.db.exec(old)
  assert.equal((await good.commit()).status, 200)
  assert.deepEqual([...good.files.get(good.path)], [...CLEAN])
  const bad = await upload(PHOTO, cut)
  await bad.w.db.exec(old)
  assert.equal((await bad.commit()).body.error, 'size_mismatch')
})
