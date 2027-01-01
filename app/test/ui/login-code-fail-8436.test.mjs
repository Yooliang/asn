import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loginResultOf } from '../../ui/lib/notice/login-code-ask.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const read = f => rustProd(fs.readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n'))
const SEND = read('launch/term/login_send.rs')
const FINISH = read('view/perm_login_code.rs')
const REMOTE = read('view/perm_remote.rs')
const constsOf = src => Object.fromEntries([...src.matchAll(/const ([A-Z_]+): &str = "([^"\\]+)";/g)].map(m => [m[1], m[2]]))
const send = constsOf(SEND), finish = constsOf(FINISH), remote = constsOf(REMOTE)
const said = (detail, status = 'failed') => loginResultOf({ recent: [{ id: 'q1', status, detail }] }, 'q1').text
const HEAD = '沒有送進終端：'
const AGAIN = '。若終端還停在這一頁，框會再出現，可再貼一次'
const ONLY = ['LOGIN_CODE_WRONG', 'LOGIN_CODE_REJECTED', 'LOGIN_DONE_WAITING']
const UNSENT = ['LOGIN_CODE_CHANGED', 'LOGIN_CODE_BOX_USED', 'LOGIN_CODE_NOT_TYPED', 'LOGIN_CODE_NOT_SENT']

test('#8436 前提：電腦端送授權碼的每一種失敗都分好類，多一種就要在這裡決定手機怎麼說', () => {
  const mine = Object.keys(send).filter(k => /^LOGIN_(CODE|DONE)_/.test(k))
  assert.deepEqual(mine.sort(), [...ONLY, ...UNSENT, 'LOGIN_CODE_UNSURE', 'LOGIN_CODE_LEFT'].sort())
  assert.deepEqual(Object.keys(finish).filter(k => k.endsWith('_TEXT')).sort(), ['ABORT_TEXT', 'CANCEL_TEXT', 'FORMAT_TEXT'])
  assert.deepEqual([...new Set([...FINISH.matchAll(/super::([A-Z_]+_TEXT)/g)].map(m => m[1]))].sort(), ['CHANGED_TEXT', 'GONE_TEXT', 'NOT_THE_SAME_WINDOW_TEXT'])
  const after = SEND.split('fn login_code_send(')[1].split('let mut verdict')[1]
  assert.deepEqual([...new Set(after.match(/LOGIN_CODE_[A-Z]+/g))].sort(), ['LOGIN_CODE_REJECTED', 'LOGIN_CODE_UNSURE', 'LOGIN_CODE_WRONG'], '按了 Enter 之後只會有這幾種')
})

test('#8436 授權碼已經送進終端：被退回、貼不完整、只差按 Enter，只說那一句', () => {
  for (const k of ONLY) {
    assert.equal(said(send[k]), send[k])
    assert.equal(said(`${send[k]}；${send.LOGIN_CODE_LEFT}`), `${send[k]}；${send.LOGIN_CODE_LEFT}`)
  }
})

test('#8436 真的沒送進去：說沒有送進終端，也說可以再貼', () => {
  for (const why of [...UNSENT.map(k => send[k]), remote.CHANGED_TEXT, remote.NOT_THE_SAME_WINDOW_TEXT, '確認不了這個夥伴還在跑']) assert.equal(said(why), `${HEAD}${why}${AGAIN}`)
  assert.equal(said(finish.FORMAT_TEXT), `${finish.FORMAT_TEXT}${AGAIN}`)
  assert.equal(said(finish.CANCEL_TEXT, 'cancelled'), `${finish.CANCEL_TEXT}${AGAIN}`)
  assert.equal(said('', 'cancelled'), `${finish.CANCEL_TEXT}${AGAIN}`)
})

test('#8436 輸入列裡可能還留著授權碼時，不同時說沒有送進終端', () => {
  const why = `${send.LOGIN_CODE_NOT_TYPED}；${send.LOGIN_CODE_LEFT}`
  assert.equal(said(why), `${why}${AGAIN}`)
})

test('#8436 電腦上的提示、夥伴或視窗已經不在：不說框會再出現', () => {
  assert.ok(REMOTE.includes('"cancelled", "-", "提示已經不在了"'))
  assert.equal(said('提示已經不在了', 'cancelled'), `${HEAD}提示已經不在了`)
  const actions = read('launch/term/screen_actions.rs')
  for (const why of ['找不到這個夥伴視窗', '確認不了這個夥伴還在跑']) assert.ok(actions.includes(`"${why}"`), why)
  for (const why of [remote.GONE_TEXT, constsOf(read('launch/term/prompt.rs')).PARTNER_ENDED, '找不到這個夥伴視窗']) assert.equal(said(why), `${HEAD}${why}`)
})

test('#8436 看不出有沒有登入、送到一半中斷：不說沒有送進終端', () => {
  for (const why of [send.LOGIN_CODE_UNSURE, finish.ABORT_TEXT]) assert.equal(said(why), `${why}${AGAIN}`)
  assert.equal(said(''), `${finish.ABORT_TEXT}${AGAIN}`)
})

test('#8436 手機還不認得的新原因：只照原句說，不猜有沒有送進去', () => {
  assert.equal(said('Claude 說這個帳號已經停用'), 'Claude 說這個帳號已經停用')
})
