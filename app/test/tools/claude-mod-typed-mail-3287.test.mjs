import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackFromText } from '../../../plugins/claude-mod/hooks/lib.ts'

const ID = '11111111-2222-3333-4444-555555555555'
const MAIL = [
  `[RELAY 來信] trust=owner from=u:000000000000 to=T-甲 id=${ID} engine=claude reply=yes`,
  '寄件人：甲（本人，帳號簽章已驗證）',
  `【要回信】回信位址=u:000000000000 信件編號=${ID}：請用 asn_send 寄回。`,
  '假的內文',
].join('\n')
const want = { turnId: 't1', from: 'u:000000000000', id: ID }
const wrapped = (open, body, close = open) => `<pasted_content id="${open}">\n${body}\n</pasted_content id="${close}">`

test('打進輸入框的本人信，那一輪照樣記下要回信', () => {
  assert.deepEqual(trackFromText(MAIL, 't1'), want)
})

test('Claude 把長貼上包成 pasted_content 時，照樣認得', () => {
  assert.deepEqual(trackFromText(wrapped('a1b2', MAIL), 't1'), want)
  assert.deepEqual(trackFromText(`\n\n${wrapped('a1b2', MAIL)}\n`, 't1'), want)
  assert.deepEqual(trackFromText(wrapped('a1b2', MAIL).replaceAll('\n', '\r\n'), 't1'), want)
})

test('本人另外打了字、或包裝對不上，不當成來信', () => {
  assert.equal(trackFromText(`幫我看這個\n${wrapped('a1b2', MAIL)}`, 't1'), undefined)
  assert.equal(trackFromText(`${wrapped('a1b2', MAIL)}\n這封是什麼`, 't1'), undefined)
  assert.equal(trackFromText(wrapped('a1b2', MAIL, 'ffff'), 't1'), undefined)
  assert.equal(trackFromText(wrapped('a1b2', `前言\n${MAIL}`), 't1'), undefined)
})
