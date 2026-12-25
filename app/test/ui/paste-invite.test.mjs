import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { parseInviteInput, pastedInvite, pastedLine } from '../../ui/lib/rooms/groups.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/invite-link.json', import.meta.url), 'utf8'))
const CODE = 'AbCdEf0123456789_-xyz', OTHER = 'Zz0123456789_-abcdefg'
const ASN = `https://myasn.app/i/${CODE}`, LINE = `https://liff.line.me/2000000000-AbCdEfGh/i/${CODE}`

test('加入群組：貼 LINE 邀請連結、整段訊息、兩條同一份的連結，都找得到那一個邀請碼', () => {
  for (const c of V.cases.filter(c => c.kind === 'code')) assert.equal(pastedInvite(c.in), c.code, c.in)
  for (const t of [
    CODE, ASN, LINE, `${LINE}?liff.state=x`, `${LINE}/`,
    `來加入我的群組：${ASN}，明天用`, `來加入\n${LINE}\n24 小時內有效`, `(${ASN})`, `<${ASN}>`, `點這裡 ${ASN}.`, `點這裡${ASN}謝謝`,
    `ASN：${ASN}\nLINE：${LINE}`, `asn://invite/${CODE} 或 ${ASN}`,
  ]) assert.equal(pastedInvite(t), CODE, t)
})

test('加入群組：不是邀請、碼不完整、別的網站、一次兩份不同的邀請，都不猜', () => {
  for (const t of [
    '', null, undefined, '來加入我的群組', `碼是 ${CODE}`, `來 https://evil.example/i/${CODE}`, `來 https://evil.example/https://myasn.app/i/${CODE}`,
    `來 https://myasn.app.evil.example/i/${CODE}`, `來 https://liff.line.me/2000000000-AbCdEfGh/c/${CODE}`, `來 https://liff.line.me/x/i/${CODE}`,
    `來 https://myasn.app/i/abc 謝謝`, `來 https://myasn.app/i/${'a'.repeat(65)}`, `來 ${ASN}%20x`,
    `甲 ${ASN} 乙 https://myasn.app/i/${OTHER}`,
  ]) assert.equal(pastedInvite(t), '', String(t))
  assert.equal(parseInviteInput(LINE), '', '點連結開 ASN 的規則不變')
  assert.equal(parseInviteInput(`來 ${ASN}`), '')
})

function setup() {
  const seen = []
  const flow = createGroupFlow({
    api: { invitePreview: async code => { seen.push(code); return { kind: 'room', room_name: '財務', inviter_name: '小明' } } },
    copy: async () => {}, openRoom: () => {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => null, logOf: () => [],
  })
  flow.openJoin()
  return { flow, seen }
}
const paste = text => { const ev = { stopped: false, preventDefault() { this.stopped = true }, clipboardData: { getData: () => text } }; return ev }

test('加入群組：貼上好幾行時，換行變成空格，碼不會跟下一行黏在一起', async () => {
  const { flow, seen } = setup()
  const ev = paste(`${ASN}\n24 小時內有效\r\n`)
  flow.pasteInvite(ev)
  assert.equal(ev.stopped, true)
  assert.equal(flow.state.input, `${ASN} 24 小時內有效`)
  await flow.lookup()
  assert.deepEqual(seen, [CODE]); assert.equal(flow.state.step, 'preview'); assert.equal(flow.state.error, '')
  assert.equal(pastedLine(`a \r\n\r\n b`), 'a b')
})

test('加入群組：只有一行就照瀏覽器原本的貼上；讀不到剪貼簿也不壞', () => {
  const { flow } = setup()
  for (const ev of [paste(ASN), paste(''), { preventDefault() { assert.fail('不該擋') } }, undefined]) flow.pasteInvite(ev)
  assert.equal(flow.state.input, '')
})

test('加入群組：貼 LINE 連結查得到邀請；一次兩份不同的邀請講得出要貼完整的，不去查', async () => {
  const a = setup(); a.flow.state.input = `來加入 ${LINE}`; await a.flow.lookup()
  assert.deepEqual(a.seen, [CODE])
  const b = setup(); b.flow.state.input = `${ASN} https://myasn.app/i/${OTHER}`; await b.flow.lookup()
  assert.deepEqual(b.seen, []); assert.match(b.flow.state.error, /邀請碼看起來不對/)
})

test('加入群組：貼上那一格接到換行處理', () => {
  const sheet = fs.readFileSync(new URL('../../ui/lib/rooms/group-sheet.mjs', import.meta.url), 'utf8')
  assert.match(sheet, /:placeholder="INVITE_INPUT_HINT" @paste="flow\.pasteInvite\(\$event\)"/)
})

test('加入群組：點連結開 ASN 照原本嚴格的規則，不從整段字裡找', async () => {
  const { flow, seen } = setup()
  await flow.openJoin(`asn://invite/${CODE}中文`)
  assert.deepEqual(seen, []); assert.match(flow.state.error, /邀請碼看起來不對/)
  await flow.openJoin(ASN)
  assert.deepEqual(seen, [CODE])
})
