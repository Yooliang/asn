import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'

const v = JSON.parse(readFileSync(new URL('../../../shared/test-vectors/web-view-crypto.json', import.meta.url), 'utf8'))
const s = { id: v.session.id, dNode: v.session.d_node, tNode: v.session.t_node, window: v.session.window, scope: v.session.scope, expiresS: v.session.expires_s }
const hex = h => Uint8Array.from(Buffer.from(h, 'hex'))
const subtle = globalThis.crypto.subtle
const te = new TextEncoder()
const NOW = v.session.expires_s - 300

async function tSide(sess, dEph) {
  const t = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])
  const e = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
  const tEph = c.b64url(new Uint8Array(await subtle.exportKey('raw', e.publicKey)))
  const tSig = c.b64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, t.privateKey, c.tMessage(sess, dEph, tEph))))
  const peer = await subtle.importKey('raw', c.unb64url(dEph), { name: 'X25519' }, false, [])
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: peer }, e.privateKey, 256))
  return { tPub: await c.publicB64(t.publicKey), tEph, tSig, key: await c.deriveFromShared(shared, sess, dEph, tEph) }
}

const frameFrom = (key, sessionId, seq, obj) => c.sealWire(key, te.encode(`asn-view-frame-v1|${sessionId}|t2d|${seq}`), seq, te.encode(JSON.stringify(obj)))

test('#4406 對照資料：電腦端認得的簽章、金鑰、畫面、結束訊號，網頁這邊算出來一樣', async () => {
  assert.equal(await c.verifySig(v.d_pub, c.dMessage(s, v.d_eph), v.d_sig), true)
  assert.equal(await c.verifySig(v.t_pub, c.tMessage(s, v.d_eph, v.t_eph), v.t_sig), true)
  const key = await c.deriveFromShared(hex(v.shared_hex), s, v.d_eph, v.t_eph)
  const rx = c.createReceiver(key, s.id)
  const got = await rx.receive(v.frame_wire)
  assert.deepEqual([got.kind, got.seq, got.frame.text], ['frame', BigInt(v.frame_seq), v.frame_text_filtered])
  assert.equal(await rx.receiveEnd(v.end_wire), v.end_code)
  const ref = await subtle.importKey('raw', hex(v.session_key_hex), { name: 'AES-GCM' }, false, ['encrypt'])
  const wire = await c.sealWire({ aes: ref }, te.encode(`asn-view-frame-v1|${s.id}|t2d|9`), 9, te.encode('{"text":"x","cursor_x":0,"cursor_y":0,"cols":1,"rows":1}'))
  assert.equal((await rx.receive(wire)).kind, 'frame', '導出的金鑰和電腦端驗過的那把相同')
})

test('#4406 打字的金鑰和電腦端導出的相同，封好的字電腦端解得開', async () => {
  const key = await c.deriveFromShared(hex(v.shared_hex), s, v.d_eph, v.t_eph)
  const ik = await c.subKey(key, c.INPUT_KEY_LABEL)
  const wire = await c.sealInput(ik, s.id, 4, 'pwd\r')
  const ref = await subtle.importKey('raw', hex(v.input_key_hex), { name: 'AES-GCM' }, false, ['decrypt'])
  const raw = c.unb64url(wire)
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(8, 20), additionalData: te.encode(`asn-view-input-v1|${s.id}|d2t|4`) }, ref, raw.slice(20))
  assert.deepEqual(JSON.parse(new TextDecoder().decode(plain)), { d: 'pwd\r' })
  assert.equal(new DataView(raw.buffer).getBigUint64(0), 4n)
})

test('#4406 網頁自己的金鑰拿不出來；發起、被看那台回應、兩邊金鑰相同', async () => {
  const dk = await c.newDeviceKey()
  assert.equal(dk.privateKey.extractable, false)
  const dPub = await c.publicB64(dk.publicKey)
  const { eph, dSig } = await c.dStart(dk.privateKey, s, NOW)
  assert.equal(await c.verifySig(dPub, c.dMessage(s, eph.publicB64), dSig), true)
  const t = await tSide(s, eph.publicB64)
  const key = await c.dFinish(t.tPub, eph, s, t.tEph, t.tSig, NOW)
  const rx = c.createReceiver(key, s.id)
  const got = await rx.receive(await frameFrom(t.key, s.id, 1, { text: 'ok', cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 }))
  assert.equal(got.frame.text, 'ok')
})

test('#4406 被看那台的簽章對不上、範圍被改、過期，都不導出金鑰', async () => {
  const dk = await c.newDeviceKey()
  const { eph } = await c.dStart(dk.privateKey, s, NOW)
  const t = await tSide(s, eph.publicB64)
  const other = await tSide(s, eph.publicB64)
  await assert.rejects(c.dFinish(other.tPub, eph, s, t.tEph, t.tSig, NOW), /bad_signature/)
  await assert.rejects(c.dFinish(t.tPub, eph, { ...s, scope: 'view' }, t.tEph, t.tSig, NOW), /bad_signature/)
  await assert.rejects(c.dFinish(t.tPub, eph, s, t.tEph, t.tSig, s.expiresS), /expired/)
  await assert.rejects(c.dStart(dk.privateKey, { ...s, expiresS: NOW + c.MAX_LIFETIME_SECS + 1 }, NOW), /bad_expiry/)
})

test('#4406 舊的或重放的畫面丟掉，連續 5 幅解不開就停', async () => {
  const key = await c.deriveFromShared(hex(v.shared_hex), s, v.d_eph, v.t_eph)
  const rx = c.createReceiver(key, s.id)
  assert.equal((await rx.receive(v.frame_wire)).kind, 'frame')
  assert.equal((await rx.receive(v.frame_wire)).kind, 'dropped', '同一幅再來一次')
  const kinds = []
  for (let i = 0; i < c.BAD_FRAMES_END; i++) kinds.push((await rx.receive('AAAA')).kind)
  assert.deepEqual(kinds, ['dropped', 'dropped', 'dropped', 'dropped', 'too_many_bad'])
  const other = c.createReceiver(key, 'another-session')
  assert.equal((await other.receive(v.frame_wire)).kind, 'dropped', '別次觀看的畫面解不開')
})

test('#4406 畫面文字只留顏色，其他控制碼去掉（和電腦端同一套）', () => {
  assert.equal(c.filterFrame('a\x1b[1;31mB\x1b[0m'), 'a\x1b[1;31mB\x1b[0m')
  assert.equal(c.filterFrame('a\x1b]52;c;ZXZpbA==\x07b'), 'ab')
  assert.equal(c.filterFrame('a\x1b]8;;http://x\x1b\\b'), 'ab')
  assert.equal(c.filterFrame('a\x1b[2Jb\x1b[5;5Hc'), 'abc')
  assert.equal(c.filterFrame('a\x1b(Bb\x1b(0c'), 'a\x1b(Bbc')
  assert.equal(c.filterFrame('a\u009bb\x07c\r\n\td'), 'abc\r\n\td')
  assert.equal(c.filterFrame('中文\x1bZ字'), '中文字')
})

test('#4406 打字先檢查：不是按鍵的控制序列、太長的都不送', () => {
  assert.doesNotThrow(() => c.checkInput('ls\r\x1b[A'))
  assert.throws(() => c.checkInput(''), /empty_input/)
  assert.throws(() => c.checkInput('a\x1b]52;c;x\x07'), /not_a_key/)
  assert.throws(() => c.checkInput('a\u009b'), /not_a_key/)
  assert.throws(() => c.checkInput('x'.repeat(c.INPUT_CALL_MAX_BYTES + 1)), /input_too_long/)
})

test('#4406 畫面欄位照電腦端的型別檢查，不認得的欄位不交出去，改一個位元組就解不開', async () => {
  const key = await c.deriveFromShared(hex(v.shared_hex), s, v.d_eph, v.t_eph)
  const rx = c.createReceiver(key, s.id)
  const base = { text: 'a', cursor_x: -1, cursor_y: 0, cols: 80, rows: 24 }
  assert.equal((await rx.receive(await frameFrom(key, s.id, 1, { ...base, cols: -1 }))).kind, 'dropped')
  assert.equal((await rx.receive(await frameFrom(key, s.id, 2, { ...base, ack: 'x' }))).kind, 'dropped')
  const ok = await rx.receive(await frameFrom(key, s.id, 3, { ...base, ack: 5, extra: '<b>' }))
  assert.deepEqual(ok.frame, { text: 'a', cursor_x: -1, cursor_y: 0, cols: 80, rows: 24, ack: 5 })
  const raw = c.unb64url(await frameFrom(key, s.id, 4, base))
  raw[raw.length - 1] ^= 1
  assert.equal((await rx.receive(c.b64url(raw))).kind, 'dropped')
  assert.equal(await rx.receiveEnd(v.end_wire), v.end_code)
  assert.equal((await rx.receive(v.frame_wire)).kind, 'dropped', `結束訊號的序號是 ${v.end_seq}，之前的畫面不再收`)
})

test('#4406 對方給壞掉的金鑰、序號不合法、打字太長或不是完整字元，都丟代碼', async () => {
  const dk = await c.newDeviceKey()
  const { eph } = await c.dStart(dk.privateKey, s, NOW)
  const t = await tSide(s, eph.publicB64)
  const zero = c.b64url(new Uint8Array(32))
  const tSig = c.b64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])).privateKey, c.tMessage(s, eph.publicB64, zero))))
  await assert.rejects(c.dFinish(t.tPub, eph, s, zero, tSig, NOW), /bad_signature/)
  const tk = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])
  const zSig = c.b64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, tk.privateKey, c.tMessage(s, eph.publicB64, zero))))
  await assert.rejects(c.dFinish(await c.publicB64(tk.publicKey), eph, s, zero, zSig, NOW), /^Error: bad_peer_key$/)
  const key = await c.deriveFromShared(hex(v.shared_hex), s, v.d_eph, v.t_eph)
  for (const bad of [0, -1, 1.5, 2 ** 64, 2n ** 64n]) await assert.rejects(c.sealInput(key, s.id, bad, 'a'), /bad_seq/, String(bad))
  await assert.rejects(c.sealInput(key, s.id, 1, 'x'.repeat(c.INPUT_MAX_DATA_BYTES + 1)), /input_too_long/)
  await assert.rejects(c.sealInput(key, s.id, 1, 'a\ud800'), /bad_format/)
  await assert.rejects(c.sealInput(key, s.id, 1, 'a\x1b]0;x\x07'), /not_a_key/)
  await assert.rejects(c.dStart(dk.privateKey, { ...s, scope: 'admin' }, NOW), /bad_expiry/)
  assert.throws(() => c.unb64url('AB'), /bad_format/)
  assert.deepEqual([...c.unb64url('AA')], [0])
})

async function freshKey() {
  return c.deriveFromShared(globalThis.crypto.getRandomValues(new Uint8Array(32)), s, v.d_eph, v.t_eph)
}
const okFrame = { text: 'x', cursor_x: 0, cursor_y: 0, cols: 1, rows: 1 }

test('#4406 網址安全編碼只認規定的字元與長度，錯了一律回格式不對', () => {
  for (const bad of ['ab+c', 'ab/c', 'abc=', 'ab c', 'a.bc', 'abé=', 'a', 'abcde'])
    assert.throws(() => c.unb64url(bad), { message: 'bad_format' }, bad)
})

test('#4406 太短或序號為 0 的密文，回格式不對而不是去解', async () => {
  const key = await freshKey()
  await assert.rejects(c.openFrame(key, s.id, c.b64url(new Uint8Array(19).fill(1))), { message: 'bad_format' })
  const raw = c.unb64url(await frameFrom(key, s.id, 1, okFrame))
  raw.fill(0, 0, 8)
  await assert.rejects(c.openFrame(key, s.id, c.b64url(raw)), { message: 'bad_format' })
})

test('#4406 畫面欄位不對就丟掉；漏掉的按鍵數有就帶出去', async () => {
  const key = await freshKey()
  const rx = c.createReceiver(key, s.id)
  const bads = [{ ...okFrame, text: 7 }, { ...okFrame, cursor_x: 1.5 }, { ...okFrame, cursor_y: '0' }, { ...okFrame, cols: 2 ** 32 }, { ...okFrame, rows: 2 ** 32 }, { ...okFrame, keys_dropped: -1 }]
  for (let i = 0; i < bads.length; i++) assert.equal((await rx.receive(await frameFrom(key, s.id, i + 1, bads[i]))).kind, i + 1 >= c.BAD_FRAMES_END ? 'too_many_bad' : 'dropped', JSON.stringify(bads[i]))
  const got = await c.createReceiver(key, s.id).receive(await frameFrom(key, s.id, 1, { ...okFrame, keys_dropped: 3 }))
  assert.equal(got.frame.keys_dropped, 3)
})

test('#4406 好的畫面一來，解不開的次數重算', async () => {
  const key = await freshKey()
  const rx = c.createReceiver(key, s.id)
  for (let i = 0; i < c.BAD_FRAMES_END - 1; i++) assert.equal((await rx.receive('AAAA')).kind, 'dropped')
  assert.equal((await rx.receive(await frameFrom(key, s.id, 1, okFrame))).kind, 'frame')
  for (let i = 0; i < c.BAD_FRAMES_END - 1; i++) assert.equal((await rx.receive('AAAA')).kind, 'dropped')
})

test('#4406 結束訊號：代碼太長、有大寫或比收過的舊，都不算', async () => {
  const key = await freshKey()
  const rx = c.createReceiver(key, s.id)
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 1, { end: 'a'.repeat(65) })), null)
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 2, { end: 'Expired' })), null)
  assert.equal((await rx.receive(await frameFrom(key, s.id, 5, okFrame))).kind, 'frame')
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 3, { end: 'expired' })), null)
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 6, { end: 'expired' })), 'expired')
})

test('#4406 貼上的字帶貼上記號', async () => {
  const ik = await c.subKey(await freshKey(), c.INPUT_KEY_LABEL)
  const raw = c.unb64url(await c.sealInput(ik, s.id, 1, '貼上', true))
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(8, 20), additionalData: te.encode(`asn-view-input-v1|${s.id}|d2t|1`), tagLength: 128 }, ik.aes, raw.slice(20))
  assert.deepEqual(JSON.parse(new TextDecoder().decode(plain)), { d: '貼上', p: true })
})

test('#4406 顏色碼只留數字和分號、不超過 64 字的', () => {
  assert.equal(c.filterFrame('\x1b[1;31ma'), '\x1b[1;31ma')
  assert.equal(c.filterFrame(`\x1b[${'1;'.repeat(40)}ma`), 'a')
  assert.equal(c.filterFrame('\x1b[?25ma'), 'a')
})

test('#4406 結束代碼剛好 32 字照收，33 字不收；序號跟收過的一樣也不收', async () => {
  const key = await freshKey()
  const rx = c.createReceiver(key, s.id)
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 1, { end: 'a'.repeat(33) })), null)
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 2, { end: 'a'.repeat(32) })), 'a'.repeat(32))
  assert.equal(await rx.receiveEnd(await frameFrom(key, s.id, 2, { end: 'expired' })), null)
})

test('#4406 畫面列數不是非負整數就丟掉', async () => {
  const key = await freshKey()
  const rx = c.createReceiver(key, s.id)
  assert.equal((await rx.receive(await frameFrom(key, s.id, 1, { ...okFrame, rows: -1 }))).kind, 'dropped')
  assert.equal((await rx.receive(await frameFrom(key, s.id, 2, { ...okFrame, rows: 1.5 }))).kind, 'dropped')
  assert.equal((await rx.receive(await frameFrom(key, s.id, 3, { ...okFrame, cols: -1 }))).kind, 'dropped')
})

test('#4406 顏色碼參數剛好 64 字照留，65 字拿掉；冒號分隔的顏色照留', () => {
  const p64 = '1;'.repeat(32)
  assert.equal(p64.length, 64)
  assert.equal(c.filterFrame(`\x1b[${p64}ma`), `\x1b[${p64}ma`)
  assert.equal(c.filterFrame(`\x1b[${p64}1ma`), 'a')
  assert.equal(c.filterFrame('\x1b[38:5:196ma'), '\x1b[38:5:196ma')
})
