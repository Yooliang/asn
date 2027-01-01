import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { askDoneText, askLabel, askResult, splitAsk } = await import('../../ui/lib/partner/ask-reply.mjs')
warm.unmount()

const golden = name => JSON.parse(fs.readFileSync(new URL(`../../src-tauri/tests/golden/acp/${name}.json`, import.meta.url), 'utf8'))
const LETTERS = golden('ask_text')
const NOTES = golden('handle_reply').map(([, [, note]]) => note).filter(Boolean)
const LETTER = LETTERS['requester="夥伴甲" timeout_ms=300000']
const SAY = { allow: '允許 AB12', deny: '拒絕 AB12', all: '全部允許 AB12' }
const TIMEOUT = '［授權詢問 AB12］逾時，已自動拒絕：寫入：/w/a.txt'
const noteOf = has => NOTES.find(n => n.includes(has)).replace(/<ID\d*>/g, 'AB12')
const PAL = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '小明', engine: 'gemini', status: 'idle', partnerId: `p_${'1'.repeat(20)}` }

const open = (log, extra = {}) => {
  let live = null
  const m = mountComponent(ChatPane, V => (live = V.reactive({ friend: PAL, me: { nick: '阿華', status: 'online' }, log, noBar: true, active: true, ...extra })), { globals: { requestAnimationFrame: f => setTimeout(f) } })
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  const buttons = () => m.findAll('.ask-act button')
  const press = async kind => { await m.trigger(buttons().find(b => b.textContent.trim() === askLabel(kind)), 'click'); await settle() }
  return { m, sent: () => m.emitted('send').map(a => a[0]), log: live.log, settle, buttons, press, done: () => m.find('.ask-done')?.textContent }
}

test('#7970 電腦端寄出的每一種詢問信都認得，按鈕送出的就是信上寫的那三句', () => {
  for (const [name, letter] of Object.entries(LETTERS)) {
    const { text, ask } = splitAsk(letter)
    const id = /詢問 ([0-9A-F]{4})/.exec(letter)[1]
    assert.deepEqual(ask?.say, { allow: `允許 ${id}`, deny: `拒絕 ${id}`, all: `全部允許 ${id}` }, name)
    assert.ok(!text.includes('請回信給') && !text.includes(id) && text.includes('分鐘內沒按會自動拒絕'), text)
  }
  assert.match(splitAsk(LETTER).text, /^Gemini 想做這件事，要不要放行？\n寫入：\/w\/a\.txt\n起因：夥伴甲 的來信\n5 分鐘內/)
})

test('#7970 不是詢問信就原樣顯示：逾時通知、中間提到的、編號對不上的、少一句的', () => {
  for (const s of ['你好', TIMEOUT, `看這封\n${LETTER}`, LETTER.replace('拒絕 AB12', '拒絕 AB13'), LETTER.replace('、「拒絕 AB12」', ''), `${LETTER}\n還有一行`, '', null]) {
    assert.deepEqual(splitAsk(s), { text: String(s ?? ''), ask: null }, String(s))
  }
})

test('#7970 結果看夥伴先回的那一則；夥伴還沒回之前看自己送出的', () => {
  const ask = splitAsk(LETTER).ask, first = { k: 'them', text: LETTER }
  const result = (...rest) => askResult([{ k: 'me', text: SAY.deny }, first, ...rest], first, ask)
  const them = text => ({ k: 'them', text }), me = text => ({ k: 'me', text })
  const [accepted, ended, several] = ['已收到', '已經結束', '筆授權在等'].map(has => them(noteOf(has)))
  assert.equal(result(), '')
  assert.equal(result(me('允許 CD34'), them('已收到：允許（CD34）'), me('先做別的'), several), '')
  for (const [kind, said] of Object.entries(SAY)) {
    assert.equal(result(me(said)), kind)
    assert.equal(result(me(said), accepted, me(SAY.deny), ended), kind)
    assert.equal(result(me(said), ended), 'closed')
  }
  assert.equal(result(me('好'), accepted), 'answered')
  assert.equal(result(them(TIMEOUT), me(SAY.allow)), 'closed')
})

for (const phone of [false, true]) {
  test(`#7970 ${phone ? '手機' : '電腦'}對話：按允許就送出，只送一次，送出後改成結果`, async () => {
    const p = open([{ k: 'them', text: LETTER, t: 1, id: 'a' }], { phone })
    try {
      await p.settle()
      assert.deepEqual(p.buttons().map(b => b.textContent.trim()), ['deny', 'all', 'allow'].map(askLabel))
      await Promise.all([p.press('allow'), p.press('deny')])
      await p.press('all')
      assert.deepEqual(p.sent(), [SAY.allow])
      p.log.push({ k: 'me', text: SAY.allow, t: 2, id: 'b' })
      await p.settle()
      assert.deepEqual([p.buttons().length, p.done()], [0, askDoneText('allow')])
    } finally { p.m.unmount() }
  })
}

test('#7970 沒送出去時先不能再按；把沒送出的那則移掉就能重按', async () => {
  const p = open([{ k: 'them', text: LETTER, t: 1, id: 'a' }])
  try {
    await p.settle()
    await p.press('deny')
    p.log.push({ k: 'unsent', id: 'unsent-1', n: 1, text: SAY.deny, why: '', busy: false, first: false, t: 2 })
    await p.settle()
    assert.deepEqual([p.done(), p.buttons().every(b => b.disabled)], [undefined, true])
    p.log.pop()
    await p.settle()
    await p.press('all')
    assert.deepEqual(p.sent(), [SAY.deny, SAY.all])
  } finally { p.m.unmount() }
})

test('#7970 群組裡的同一段字、自己送出的同一段字都不長按鈕', async () => {
  const p = open([{ k: 'me', text: LETTER, t: 1, id: 'a' }])
  const room = open([{ k: 'them', text: LETTER, t: 1, id: 'a', who: '小寶', kind: 'person' }], { friend: { id: 'room1', room: true, nick: '群組', status: 'online' } })
  try {
    await p.settle(); await room.settle()
    assert.deepEqual([p.buttons().length, room.buttons().length], [0, 0])
    assert.match(room.m.container.textContent, /請回信給/)
  } finally { p.m.unmount(); room.m.unmount() }
})
