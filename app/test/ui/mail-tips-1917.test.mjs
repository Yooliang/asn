import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TIPS, stampOf, tipsText } from '../helpers/mail-tips.mjs'
import { splitChoice } from '../../ui/lib/partner/ask-choice.mjs'
import { ledgerFill, ledgerHotRow, ledgerScan } from '../../ui/lib/link/inbox-ledger.mjs'
import { NUDGE_HINT } from '../../ui/lib/chat/text.mjs'
import { CALL_MARKER } from '../../ui/lib/call/call-session.mjs'

const read = p => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const V = JSON.parse(read('shared/test-vectors/mail-tips.json'))
const common = id => TIPS.fixed.common.find(c => c.id === id).text

test('#1917 ASN 提示：固定、變動兩段照順序組，實際對話不在裡面，每一例的字都對', () => {
  assert.ok(V.cases.length >= 8)
  for (const c of V.cases) assert.equal(tipsText(c.tips, { vendor: c.vendor }), c.text, c.name)
})

test('#1917 ASN 提示：改了字沒加版本號會紅，舊信才查得回當時的字', () => {
  assert.equal(V.stamps[TIPS.v], stampOf(TIPS), '改了 shared/mail-tips.json 就把 v 加一，並在 shared/test-vectors/mail-tips.json 的 stamps 加上這一版')
  assert.equal(Math.max(...Object.keys(V.stamps).map(Number)), TIPS.v)
  assert.equal(tipsText({ ...V.cases[0].tips, v: TIPS.v + 1 }), '', '手上沒有那一版的字就不組，不拿別版的字充數')
})

test('#1917 ASN 提示的正本，跟各端現在寫死的那幾句一字不差', () => {
  const mail = read('app/src-tauri/src/bridge/mail.rs')
  assert.ok(mail.includes(`RESPONSIVE_HEAD: &str = "${common('background')}"`))
  const tail = /RESPONSIVE_TAIL: &str = "([^"]+)"/.exec(mail)[1]
  assert.ok(common('address').startsWith(tail))
  assert.ok(mail.includes(`VOICE_NOTE: &str = "（語音通話：${TIPS.changing.acts.voice}）"`))
  const claude = read('app/src-tauri/src/vendors/claude/claude_mail.rs')
  const afterFork = line => line.slice(line.indexOf('主視窗繼續做事'))
  for (const v of ['claude', 'claude_no_mod']) assert.ok(claude.includes(`${afterFork(TIPS.fixed.vendors[v][0])}"`), v)
  const pi = /Some\("(要請擁有者決定時[^"]+)，"\)/.exec(read('app/src-tauri/src/bridge/engines/pi.rs'))[1]
  assert.ok(pi.endsWith(`${TIPS.fixed.vendors.pi[0].split('；')[1].slice(0, -1)}）`))
  assert.equal(TIPS.changing.acts.nudge, NUDGE_HINT)
  assert.equal(`（${TIPS.changing.acts.call}）`, CALL_MARKER)
})

test('#1917 回答會自動寄回去的夥伴，不叫它把事情丟到背景', () => {
  const told = tipsText({ v: TIPS.v, at: '2026-12-27T12:15:00Z', vendor: 'auto', acts: [], status: [] })
  assert.ok(!told.includes(common('background')) && told.includes(common('secret')))
})

test('#1917 固定段叫夥伴開始做事或換工作時回報一句：說的是他手上真的有的工具或指令；沒有的那一種不說', () => {
  const line = vendor => tipsText({ v: TIPS.v, at: '2026-12-27T12:15:00Z', vendor, acts: [], status: [] }).split('\n').filter(l => l.startsWith('開始做事或換工作時'))
  const has = {
    claude: ['asn_status', 'plugins/claude-mod/hooks/register.ts'],
    pi: ['asn_status', 'plugins/pi/index.ts'],
    claude_no_mod: ['status', 'app/src-tauri/src/cli/mod.rs'],
    cloud: ['status', 'plugins/cloud-agent/python/poll.py'],
    muse: ['partner_status', 'plugins/muse/asn.py'],
  }
  for (const [vendor, [name, file]] of Object.entries(has)) {
    assert.equal(line(vendor).length, 1, vendor)
    assert.match(line(vendor)[0], new RegExp(`用 (asn-cli )?${name} `), vendor)
    assert.match(read(file), new RegExp(`['"]${name}['"]`), file)
  }
  assert.ok(fs.existsSync(new URL('../../../plugins/cloud-agent/node/status.mjs', import.meta.url)))
  assert.deepEqual(line('auto'), [])
})

const tipsFor = who => ({ v: 1, at: '2026-12-27T12:15:00Z', vendor: 'claude', acts: [], status: [{ who: 'self', quota: { state: who } }] })
const said = { seq: 7, from: 'u:3cda66252c34', body: '嗨', at: '2026-12-27T12:15:00Z', for_me: true }

test('#1917 本機帳本：提示放在各人自己的格子，和內文分開；加這一欄不用升版本，沒有這一欄的舊紀錄照讀', () => {
  const { row } = ledgerHotRow({ views: { 'p:a': { ...said, tips: tipsFor('ok') }, 'p:b': { ...said, tips: tipsFor('exhausted') } } })
  assert.equal(row.v, 1)
  assert.equal(row.msg.body, '嗨')
  assert.equal('tips' in row.msg, false)
  assert.deepEqual([row.per['p:a'].tips.status[0].quota.state, row.per['p:b'].tips.status[0].quota.state], ['ok', 'exhausted'])
  const { row: old } = ledgerHotRow({ views: { 'p:a': { ...said, seq: 6 } } })
  const back = ledgerScan({ lines: [JSON.stringify(old), JSON.stringify(row)] })
  assert.deepEqual([back.bad, back.holes, back.rows.length], [[], [], 2])
  assert.equal(back.rows[0].per['p:a'].tips, undefined)
})

test('#1917 本機帳本：替後來的人補格子、再拉一次，都不會蓋掉當時記的提示', () => {
  const first = ledgerHotRow({ views: { 'p:a': { ...said, tips: tipsFor('exhausted') } } }).row
  const again = ledgerHotRow({ views: { 'p:a': { ...said, tips: tipsFor('ok') } } }).row
  const got = ledgerFill({ rows: [first], member: 'p:a', since: 6, got: [again], last_seq: 7, full: false })
  assert.equal(got.rows[0].per['p:a'].tips.status[0].quota.state, 'exhausted')
})

test('#9068 背景夥伴照提示寫的列選項，對話畫面認得出來', () => {
  const line = TIPS.fixed.vendors.auto.find(l => l.includes('[ASN_ASK]'))
  for (const part of ['[ASN_ASK]', '1. 選項', '2. 選項', '兩到四個、每個 80 字內', '[ASN_ASK_END]', '擁有者本人一對一來信', '別人來信和群組訊息不要這樣列']) assert.ok(line.includes(part), part)
  assert.deepEqual(splitChoice('先看完了。\n[ASN_ASK]\n題目\n1. 選項\n2. 選項\n[ASN_ASK_END]')?.labels, ['選項', '選項'])
})

test('#9005 要請擁有者決定時用選項框：跳得出選項框的每一家是同一句，還沒有的不提', () => {
  const told = vendor => tipsText({ v: TIPS.v, at: '2026-12-27T12:15:00Z', vendor, acts: [], status: [] }).split('\n')
  const about = Object.fromEntries(Object.keys(TIPS.fixed.vendors).map(v => [v, told(v).filter(l => l.includes('選項框')).length]))
  assert.deepEqual(about, { claude: 2, claude_no_mod: 2, pi: 2, auto: 0, cloud: 0, muse: 0, inbox: 0 })
  for (const v of ['claude', 'claude_no_mod', 'pi']) {
    assert.ok(told(v).includes(common('decide')), v)
    assert.equal(told(v).filter(l => l.includes('要請擁有者決定')).length, 1, v)
  }
})

test('#9499 收件匣模式的夥伴：教他自己寄回去，每個參數都是 asn-cli send 收的', () => {
  const told = tipsText({ v: TIPS.v, at: '2026-12-27T12:15:00Z', vendor: 'auto', acts: [], status: [] }, { vendor: 'inbox' })
  assert.ok(!told.includes('原樣寄回') && !told.includes('[ASN_ASK]'))
  const reply = TIPS.fixed.vendors.inbox[0]
  const flags = reply.match(/--[a-z-]+/g)
  assert.deepEqual(flags, ['--to', '--reply-to', '--body', '--reply', '--no-reply'])
  const send = read('app/src-tauri/src/cli/send.rs')
  for (const f of flags) assert.ok(send.includes(`"${f}" => a.`), f)
})
