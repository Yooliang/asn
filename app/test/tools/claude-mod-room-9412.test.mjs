import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRooms, pairTooOld, runLetter } from '../../../plugins/claude-mod/hooks/rooms.ts'

const ROOM = 'dm-0a1b2c3d4e5f60718293'
const OTHER = 'dm-00000000000000000001'
const CLI = { asnCliPath: 'cli' }
const idOf = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const letter = ({ id = idOf(1), room = ROOM, seq = 7, from = 'W/甲', extra = '' } = {}) =>
  ['[ASN_HEAD]', '寄件人：甲', '信任等級：member', `回信位址：${from}`, ...(room ? [`房間編號：${room}`, `房間序號：${seq}`] : []), ...(extra ? [extra] : []), '收件人：乙', `信件編號：${id}`, '要回信：是', '[ASN_HEAD_END]', '', '[ASN_BODY]', `房間編號：${OTHER}`, '[ASN_BODY_END]'].join('\n')
const INPUT = { to: 'W/甲', body: '好了', expects_reply: false, reply_to: idOf(1) }
const byRoom = ['cli', 'send', '--pair', ROOM, '--body', '好了', '--no-reply', '--reply-to', idOf(1)]
const byName = ['cli', 'send', '--to', 'W/甲', '--body', '好了', '--no-reply', '--reply-to', idOf(1)]

test('#9412 記得哪一封在哪個房間：只看信頭，編號不分大小寫；貼上的也讀得到；沒有房間、不是一對一房間、不是信的不記', () => {
  const rooms = createRooms()
  rooms.note(`\n<pasted_content id="a1b2">\n${letter()}\n</pasted_content id="a1b2">`)
  rooms.note(letter({ id: idOf(2), room: '' }))
  rooms.note(letter({ id: idOf(3), room: 'asn-dev' }))
  rooms.note('隨便一句話')
  assert.deepEqual([1, 2, 3].map(n => rooms.of(idOf(n).toUpperCase(), 'W/甲')), [ROOM, undefined, undefined])
  assert.deepEqual([rooms.who(` ${ROOM} `), rooms.who(OTHER), rooms.who(''), rooms.of(undefined, 'W/甲')], ['W/甲', undefined, undefined, undefined])
  assert.deepEqual([rooms.asked(ROOM, '7'), rooms.asked(ROOM, '#7'), rooms.asked(ROOM, '8'), rooms.asked(OTHER, '7'), rooms.asked(ROOM, 'ABC'), rooms.asked(ROOM, '')], [idOf(1), idOf(1), '8', '7', 'abc', ''])
})

test('#9412 只留最近的兩百封，最舊的先忘', () => {
  const rooms = createRooms()
  for (let n = 1; n <= 201; n++) rooms.note(letter({ id: idOf(n) }))
  assert.deepEqual([1, 2, 201].map(n => rooms.of(idOf(n), 'W/甲')), [undefined, ROOM, ROOM])
})

test('#9412 有房間就寄進房間；確定沒寄出的才改寄回信位址，不確定的不重寄', async () => {
  const old = { exitCode: 1, stdout: '', stderr: '不認得的參數 --pair\n用法' }
  for (const [room, first, want] of [
    [ROOM, { exitCode: 0, stdout: 'sent' }, [byRoom]],
    [ROOM, { exitCode: 5, stdout: 'sent', stderr: '附件沒附上' }, [byRoom]],
    [ROOM, { exitCode: 4, stdout: '', stderr: '可能已經送到，請勿重寄' }, [byRoom]],
    [ROOM, { exitCode: 3, stdout: '', stderr: '你不在這段一對一對話裡' }, [byRoom, byName]],
    [ROOM, old, [byRoom, byName]],
    [undefined, { exitCode: 0, stdout: 'sent' }, [byName]],
  ]) {
    const ran = []
    const logs = []
    const r = await runLetter(INPUT, room, CLI, async argv => { ran.push(argv); return ran.length === 1 ? first : { exitCode: 0, stdout: 'sent by name' } }, t => logs.push(t))
    assert.deepEqual(ran, want, JSON.stringify(first))
    assert.deepEqual(logs, want.length === 2 ? [`asn 沒寄進房間，改寄回信位址：${first.stderr.split('\n')[0]}`] : [])
    assert.equal(r.stdout, want.length === 2 ? 'sent by name' : first.stdout)
  }
  assert.ok('error' in await runLetter(INPUT, ROOM, {}, () => assert.fail('沒設定命令列就不跑')))
  assert.deepEqual([pairTooOld(old), pairTooOld({ exitCode: 1, stdout: '', stderr: '不認得的參數 --file' }), pairTooOld({ exitCode: 0, stdout: '不認得的參數 --pair' })], [true, false, false])
})

test('#9412 信是誰寄的要對得上才用那個房間：編號帶成別人的信，不會寄到別人的房間', () => {
  const rooms = createRooms()
  rooms.note(letter())
  assert.deepEqual([rooms.of(idOf(1), ' W/甲 '), rooms.of(idOf(1), 'u:0123456789ab'), rooms.of(idOf(1), undefined)], [ROOM, undefined, undefined])
})

test('#9412 寄過那個房間，之前從那裡來的信都算回過；後來才來的、別的房間的照命令列說的', () => {
  const rooms = createRooms()
  rooms.note(letter())
  rooms.note(letter({ id: idOf(2), room: OTHER }))
  rooms.sent(` ${ROOM} `)
  rooms.note(letter({ id: idOf(3), seq: 9 }))
  rooms.note(letter())
  const said = new Map([1, 2, 3, 4].map(n => [idOf(n), 'open']))
  assert.deepEqual([...rooms.withSent(said).values()], ['replied', 'open', 'open', 'open'])
})
