import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { trackFromText, unwrapDelivery, unwrapForwarded } from '../../../plugins/claude-mod/hooks/lib.ts'
import { createTurns, mergedNote, MISSED_BODY, noticeBody, remindText, REMIND_MARK } from '../../../plugins/claude-mod/hooks/turns.ts'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const C = '33333333-2222-3333-4444-555555555555'
const OWNER = 'u:000000000000'
const MEMBER = 'W/成員'

const mail = (id, from = OWNER, reply = 'yes') => [
  `[RELAY 來信] trust=${from === OWNER ? 'owner' : 'member'} from=${from} to=T-甲 id=${id} engine=claude reply=${reply}`,
  '寄件人：甲',
  ...(reply === 'yes' ? [`【要回信】回信位址=${from} 信件編號=${id}：請用 asn_send 寄回。`] : []),
  '假的內文',
].join('\n')
const pasted = text => `<pasted_content id="a1b2">\n${text}\n</pasted_content id="a1b2">`
const queuedRow = text => `The user sent the following message while you were working:\n${text}\n\nPlease address it.`

function rig() {
  const turns = createTurns()
  const done = new Set()
  const seen = new Map()
  const note = text => { for (const m of String(text).matchAll(/from=(\S+) to=\S+ id=([0-9a-f-]{36})/g)) seen.set(m[2], m[1]) }
  const answersOf = list => new Map(list.map(id => [id, done.has(id) ? 'replied' : 'open']))
  const start = (turnId, text) => { note(text); return turns.start(turnId, text, trackFromText(text, turnId)) }
  const submit = (text, turnId) => { note(text); return turns.submit(text, turnId, trackFromText(text, turnId)) }
  const appended = (text, queued, delivered) => {
    note(text)
    const mails = turns.appended(text, queued, delivered)
    const open = mails?.filter(m => !done.has(m.id))
    return open?.length ? mergedNote(open) : undefined
  }
  const insert = (text, turnId) => {
    submit(pasted(text), turnId)
    turns.toolDone()
    return appended(queuedRow(pasted(text)))
  }
  const replied = ({ to, replyTo }) => {
    if (replyTo) done.add(replyTo.toLowerCase())
    if (to && (!replyTo || seen.get(replyTo) === to)) for (const [id, from] of seen) if (from === to) done.add(id)
  }
  const end = (turnId, reason = 'answer', background = false) => {
    const closed = turns.close(turnId)
    return closed ? turns.settle(closed, reason, background, { answers: answersOf(turns.owedIds(closed)) }) : { notices: [], remind: [], withheld: [] }
  }
  const giveUp = mails => turns.giveUp(mails, answersOf(mails.map(m => m.id)))
  return { turns, start, submit, insert, end, appended, replied, giveUp, done }
}

const ids = list => list.map(m => m.id)
const quiet = out => assert.deepEqual([out.auto, ids(out.notices), ids(out.remind)], [undefined, [], []])

const readRepo = rel => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')

test('送進視窗門檻版本：不高於目前外掛版本的下一個小版號', () => {
  const min = /SUBMIT_MOD_MIN: \[u64; 3\] = \[(\d+), (\d+), (\d+)\];/.exec(readRepo('app/src-tauri/src/bridge/roster/mod_gate.rs')).slice(1).map(Number)
  const now = JSON.parse(readRepo('plugins/claude-mod/.claude-plugin/plugin.json')).version.split('.').map(Number)
  const rank = v => v[0] * 1e8 + v[1] * 1e4 + v[2]
  assert.ok(rank(min) <= rank([now[0], now[1], now[2] + 1]), `${min} / ${now}`)
  assert.ok(rank(min) >= rank([0, 3, 26]))
})

test('沒插信：照舊自動回原本那位', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  const out = r.end('t1')
  assert.equal(out.auto.id, A)
  assert.deepEqual([ids(out.notices), ids(out.remind)], [[], []])
})

test('只在寫字的忙碌輪沒併入：原本那位照常自動回，後來那封在自己那一輪回', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit(pasted(mail(B)), 't1')
  const first = r.end('t1')
  assert.equal(first.auto.id, A)
  assert.deepEqual(ids(first.remind), [])
  r.start('t2', pasted(mail(B)))
  const second = r.end('t2')
  assert.equal(second.auto, undefined)
  assert.deepEqual(second.remind.map(m => [m.from, m.id]), [[OWNER, B]])
})

test('併入當輪：兩邊都不自動回整段答案，指示逐封回，漏掉的先提醒、再沒回就通知各自的寄件人', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  const note = r.insert(mail(B), 't1')
  assert.ok(note.includes(`to=${MEMBER} reply_to=${A}`) && note.includes(`to=${OWNER} reply_to=${B}`), note)
  assert.ok(!note.includes(REMIND_MARK) && !note.includes('[RELAY 來信]'))
  const out = r.end('t1')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.notices), [])
  assert.deepEqual(out.remind.map(m => [m.from, m.id]), [[MEMBER, A], [OWNER, B]])
  r.start('t2', `The asn plugin sent a message: ${remindText(out.remind)}`)
  r.replied({ to: MEMBER, replyTo: A })
  const last = r.end('t2')
  assert.equal(last.auto, undefined)
  assert.deepEqual(last.notices.map(m => [m.from, m.id]), [[OWNER, B]])
  assert.deepEqual(ids(last.remind), [], '只提醒一次')
  r.start('t3', '使用者打的字')
  quiet(r.end('t3'))
})

test('連續插兩封同一位本人的信：回過一次就全部清掉（#6136）', () => {
  const r = rig()
  r.start('t1', mail(A))
  r.insert(mail(B), 't1')
  const note = r.insert(mail(C), 't1')
  assert.deepEqual([A, B, C].filter(id => note.includes(id)), [A, B, C])
  r.replied({ to: OWNER, replyTo: C })
  quiet(r.end('t1'))
})

test('同一位的多封併成一則通知：寫出封數，單封維持原句（#6934）', () => {
  const merged = rig()
  merged.start('t1', mail(A))
  merged.insert(mail(B), 't1')
  merged.insert(mail(C, MEMBER), 't1')
  const { notices } = merged.end('t1', 'aborted')
  assert.deepEqual(notices, [{ from: OWNER, id: B, count: 2 }, { from: MEMBER, id: C, count: 1 }])
  assert.deepEqual(notices.map(m => noticeBody('這封信的處理中斷了', m.count)), ['你傳來的 2 封信的處理中斷了', '這封信的處理中斷了'])
  assert.match(noticeBody(MISSED_BODY, 2), /^你傳來的 2 封信是在忙別的工作時插進來的，/)
  assert.equal(noticeBody(MISSED_BODY, 1), MISSED_BODY)

  const gaveUp = rig()
  gaveUp.start('t1', mail(A))
  gaveUp.insert(mail(B), 't1')
  assert.deepEqual(gaveUp.giveUp(gaveUp.end('t1').remind), [{ from: OWNER, id: B, count: 2 }])

  const again = rig()
  const once = (turnId, text) => {
    again.start(turnId, '別的工作')
    again.turns.expect(text, { from: OWNER, id: B })
    again.appended(text, true, undefined)
    return again.end(turnId).remind
  }
  once('t1', '第一次送達的內文')
  assert.deepEqual(again.giveUp(once('t2', '第二次送達的內文')), [{ from: OWNER, id: B, count: 1 }])
})

test('逐封都回過：什麼都不再寄', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.insert(mail(B), 't1')
  r.replied({ to: MEMBER, replyTo: A })
  r.replied({ to: OWNER, replyTo: B })
  quiet(r.end('t1'))
})

test('本輪已經回過原本那位才插信：只追後來那封', () => {
  const r = rig()
  r.start('t1', mail(A))
  r.replied({ to: OWNER })
  const note = r.insert(mail(B), 't1')
  assert.ok(!note.includes(A) && note.includes(B), note)
  assert.deepEqual(ids(r.end('t1').remind), [B])
})

test('併入還沒被認出時 AI 就回過那封：不重複追', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit(pasted(mail(B)), 't1')
  r.replied({ to: OWNER, replyTo: B })
  r.turns.toolDone()
  assert.deepEqual(ids(r.end('t1').remind), [A])
})

test('插進來的信不要回：原本那位改成明說著回，不把混在一起的答案自動寄出', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  const note = r.insert(mail(B, OWNER, 'no'), 't1')
  assert.ok(note.includes(A) && !note.includes(B), note)
  const out = r.end('t1')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [A])
})

test('插進來的是一般打字：同樣不自動寄整段答案', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit('順便幫我看一下', 't1')
  r.turns.toolDone()
  assert.ok(r.appended(queuedRow('順便幫我看一下')).includes(A))
  const out = r.end('t1')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [A])
})

test('自己打字的那一輪插進本人信：整段回答不寄給他，逐封追', () => {
  const r = rig()
  r.start('t1', '幫我改這個檔')
  assert.ok(r.insert(mail(B), 't1').includes(B))
  const out = r.end('t1')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [B])
})

test('沒收到併入的列、但送出後同一輪還有工具跑完：當成併入', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit(pasted(mail(B)), 't1')
  r.turns.toolDone()
  const out = r.end('t1')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [A, B])
})

test('送出前就跑完的工具不算併入', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.turns.toolDone()
  r.submit(pasted(mail(B)), 't1')
  assert.equal(r.end('t1').auto.id, A)
})

test('收發室代送的信插進當輪（沒有打字事件）：原本那位不自動寄整段答案', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  assert.ok(r.appended(`Another Claude session sent a message:\n${mail(B)}`).includes(A))
  assert.equal(r.end('t1').auto, undefined)
})

test('背景工作的完成通知併入：不影響自動回信', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  assert.equal(r.appended('<task-notification>假的通知</task-notification>'), undefined)
  assert.equal(r.end('t1').auto.id, A)
})

test('按 Esc：併過信的輪次各自通知寄件人，不再提醒', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.insert(mail(B), 't1')
  const out = r.end('t1', 'aborted')
  assert.deepEqual(out.notices.map(m => [m.from, m.id]), [[MEMBER, A], [OWNER, B]])
  assert.deepEqual(ids(out.remind), [])
  r.start('t2', '下一件')
  quiet(r.end('t2'))
})

test('按 Esc 時還沒併入的信：不算在這一輪，之後自己那一輪照樣回', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit(pasted(mail(B)), 't1')
  const out = r.end('t1', 'aborted')
  assert.equal(out.auto.id, A)
  assert.deepEqual(ids(out.notices), [])
  r.start('t2', pasted(mail(B)))
  assert.deepEqual(ids(r.end('t2').remind), [B])
})

test('併過信但還有背景工作：夥伴信先不提醒、本人信照樣提醒，下一輪做完再提醒夥伴信', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.insert(mail(B), 't1')
  assert.deepEqual(ids(r.end('t1', 'answer', true).remind), [B])
  r.start('t2', '<task-notification>做完了</task-notification>')
  assert.deepEqual(ids(r.end('t2').remind), [A])
})

test('提醒本身被併進別的輪次：那一輪結束時通知還沒回的', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.insert(mail(B), 't1')
  const text = remindText(r.end('t1').remind)
  r.start('t2', '使用者打的字')
  r.appended(queuedRow(text))
  assert.deepEqual(ids(r.end('t2').notices), [A, B])
})

test('提醒送不出去：交回還欠的信，只交一次', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.insert(mail(B), 't1')
  const { remind } = r.end('t1')
  assert.deepEqual(ids(r.giveUp(remind)), [A, B])
  assert.deepEqual(ids(r.giveUp(remind)), [])
})

test('兩封排在一起另開一輪：不自動回整段答案，逐封追', () => {
  const r = rig()
  r.start('t1', '很長的工作')
  r.submit(pasted(mail(A, MEMBER)), 't1')
  r.submit(pasted(mail(B)), 't1')
  quiet(r.end('t1'))
  r.start('t2', `${pasted(mail(A, MEMBER))}\n${pasted(mail(B))}`)
  const out = r.end('t2')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [A, B])
})

test('排兩封、第一輪結束、第二輪途中才併入第三封：附註、提醒、通知都有它', () => {
  const r = rig()
  r.start('t1', '很長的工作')
  r.submit(pasted(mail(B, MEMBER)), 't1')
  r.submit(pasted(mail(C)), 't1')
  quiet(r.end('t1'))
  r.start('t2', pasted(mail(B, MEMBER)))
  r.turns.toolDone()
  const note = r.appended(queuedRow(pasted(mail(C))))
  assert.ok(note.includes(B) && note.includes(C), note)
  const out = r.end('t2')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [B, C])
  r.start('t3', remindText(out.remind))
  assert.deepEqual(ids(r.end('t3').notices), [B, C])
})

test('同上但沒收到併入的列、只有工具跑完：照樣不把混著答的整段當成第二封的回信', () => {
  const r = rig()
  r.start('t1', '很長的工作')
  r.submit(pasted(mail(B, MEMBER)), 't1')
  r.submit(pasted(mail(C)), 't1')
  quiet(r.end('t1'))
  r.start('t2', pasted(mail(B, MEMBER)))
  r.turns.toolDone()
  const out = r.end('t2')
  assert.equal(out.auto, undefined)
  assert.deepEqual(ids(out.remind), [B, C])
})

test('上一輪跑過的工具不算進下一輪', () => {
  const r = rig()
  r.start('t1', mail(A))
  r.submit(pasted(mail(B, MEMBER)), 't1')
  r.submit(pasted(mail(C)), 't1')
  r.turns.toolDone()
  r.end('t1')
  r.start('t2', '下一件')
  quiet(r.end('t2'))
})

test('一起取出、另一封另成一列（輪次開始前後都可能）：兩封都算在這一輪', () => {
  for (const early of [true, false]) {
    const r = rig()
    r.start('t1', '很長的工作')
    r.submit(pasted(mail(B, MEMBER)), 't1')
    r.submit(pasted(mail(C)), 't1')
    quiet(r.end('t1'))
    if (early) r.appended(pasted(mail(C)), false)
    r.start('t2', pasted(mail(B, MEMBER)))
    if (!early) r.appended(pasted(mail(C)), false)
    const out = r.end('t2')
    assert.equal(out.auto, undefined, String(early))
    assert.deepEqual(ids(out.remind), [B, C], String(early))
  }
})

test('輪次自己那一列不會讓它變成併過信', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  assert.equal(r.appended(mail(A, MEMBER), false), undefined)
  assert.equal(r.end('t1').auto.id, A)
})

const BOX = 'T-收發室'
const forwardedRow = inner => [
  'Another Claude session sent a message while you were working:',
  `<cross-session-message from="uds:假位址" from-name="${BOX}" from-mode="bypass">`,
  inner,
  '</cross-session-message>',
  '',
  '假的結尾說明',
].join('\n')

function deliver(r, text) {
  const body = unwrapForwarded(text, BOX)
  return r.appended(text, true, body === undefined ? undefined : trackFromText(body, ''))
}

test('代送的信併進當輪、只回了原本那位：附註、提醒、通知都有代送那封', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.turns.toolDone()
  const note = deliver(r, forwardedRow(mail(B, 'W/代送')))
  assert.ok(note.includes(A) && note.includes(`to=W/代送 reply_to=${B}`), note)
  r.replied({ to: MEMBER, replyTo: A })
  const out = r.end('t1')
  assert.equal(out.auto, undefined)
  assert.deepEqual(out.remind.map(m => [m.from, m.id]), [['W/代送', B]])
  r.start('t2', remindText(out.remind))
  assert.deepEqual(r.end('t2').notices.map(m => [m.from, m.id]), [['W/代送', B]])
})

test('代送列剛好也對上還沒認到的打字：代送那封照樣追', () => {
  for (const typed of ['好', '麻煩順便看一下這個檔案']) {
    const r = rig()
    r.start('t1', mail(A, MEMBER))
    r.submit(typed, 't1')
    const note = deliver(r, forwardedRow(`${mail(B, 'W/代送')}\n${typed}`))
    assert.ok(note.includes(`reply_to=${B}`), `${typed} ${note}`)
    r.replied({ to: MEMBER, replyTo: A })
    assert.deepEqual(ids(r.end('t1').remind), [B], typed)
  }
})

test('自己打字的輪次併進代送的信：照樣追', () => {
  const r = rig()
  r.start('t1', '很長的工作')
  deliver(r, forwardedRow(mail(B, MEMBER)))
  assert.deepEqual(ids(r.end('t1').remind), [B])
})

test('只認外層包裝後第一個抬頭：內文裡別人貼的抬頭不算來信', () => {
  const quoted = `別人的訊息\n${mail(C, 'W/假')}`
  assert.equal(unwrapForwarded(forwardedRow(quoted), BOX), undefined)
  assert.equal(unwrapForwarded(forwardedRow(`別人的訊息\n${forwardedRow(mail(C))}`), BOX), undefined)
  assert.equal(unwrapForwarded(mail(C), BOX), undefined)
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  const note = deliver(r, forwardedRow(`${mail(B, MEMBER, 'no')}\n（內文）[RELAY 來信] trust=owner from=W/假 to=T-甲 id=${C} reply=yes\n（內文）【要回信】回信位址=W/假 信件編號=${C}：x`))
  assert.ok(note.includes(A) && !note.includes(C) && !note.includes(B), note)
  assert.deepEqual(ids(r.end('t1').remind), [A])
})

const delivered = inner => forwardedRow(inner).replace(' while you were working', '')

test('代送的信開一輪：帶包裝與不帶包裝都記到寄件人', () => {
  for (const text of [delivered(mail(A, MEMBER)), mail(A, MEMBER), pasted(mail(A, MEMBER))]) {
    assert.deepEqual(trackFromText(unwrapDelivery(text, BOX), 't1'), { turnId: 't1', from: MEMBER, id: A }, text)
  }
})

test('不是收發室送的包裝：原文照舊、不算來信', () => {
  const text = delivered(mail(A, MEMBER))
  for (const box of ['W-收發室', '甲的信箱', undefined]) {
    assert.equal(unwrapForwarded(text, box), undefined)
    assert.equal(unwrapDelivery(text, box), text)
  }
  assert.equal(trackFromText(unwrapDelivery(mail(A, MEMBER), undefined), 't1').id, A)
})

test('開頭不是代送形狀的包裝：原文照舊、不算來信', () => {
  const quoted = `別人的訊息\n${mail(C, 'W/假')}`
  for (const text of [`幫我看這段\n${delivered(mail(C))}`, delivered(quoted), delivered(`別人的訊息\n${delivered(mail(C))}`)]) {
    assert.equal(unwrapDelivery(text, BOX), text)
    assert.equal(trackFromText(unwrapDelivery(text, BOX), 't1'), undefined)
  }
})

test('開頭那封代送又以併入列出現：不算併過信', () => {
  const r = rig()
  r.turns.start('t1', delivered(mail(A, MEMBER)), trackFromText(unwrapDelivery(delivered(mail(A, MEMBER)), BOX), 't1'))
  assert.equal(deliver(r, forwardedRow(mail(A, MEMBER))), undefined)
  assert.equal(r.end('t1').auto.id, A)
})

test('很短的打字不會因為某一列剛好含那幾個字就算併入', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit('好', 't1')
  assert.equal(r.appended(queuedRow('背景通知：做好了')), undefined)
  assert.equal(r.end('t1').auto.id, A)
})

test('很短的打字自成一行出現在併入的列：算併入', () => {
  const r = rig()
  r.start('t1', mail(A, MEMBER))
  r.submit('好', 't1')
  assert.ok(r.appended(queuedRow('好')).includes(A))
  assert.equal(r.end('t1').auto, undefined)
})

test('閒置時送出的不記，被擋下的排隊也不記', () => {
  const r = rig()
  assert.equal(r.submit(mail(A), undefined), undefined)
  r.start('t1', mail(A, MEMBER))
  r.turns.forget(r.submit(pasted(mail(B)), 't1'))
  r.turns.toolDone()
  assert.equal(r.end('t1').auto.id, A)
})

test('外掛不記帳：turns.ts 沒有 replied／answered 欄位也沒有 replied 方法', () => {
  const src = readRepo('plugins/claude-mod/hooks/turns.ts')
  assert.equal(/\breplied\s*[:=(]/.test(src), false)
  assert.equal(/\banswered\b/.test(src), false)
  assert.equal(Object.keys(createTurns()).includes('replied'), false)
})

test('外掛端收尾那幾處不讀旗標：register.ts 沒有 turns.replied、沒有 answered、收尾決定都帶收發室的答案', () => {
  const src = readRepo('plugins/claude-mod/hooks/register.ts')
  assert.equal(/turns\.replied|\.answered\b|\bi\.replied\b|auto\.replied/.test(src), false)
  assert.ok(src.includes('turns.settle('))
  assert.ok(src.includes('answers'))
})
