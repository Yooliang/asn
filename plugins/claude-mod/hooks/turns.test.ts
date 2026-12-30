import { expect, test } from 'claude-code/testing'
import { createTurns, mergedNote, remindText } from './turns'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const OWNER = 'u:3cda66252c34'

test('#3908 本人的信只剩內文進視窗：認信靠送出時記下的資訊，不自動寄整段、改提醒', () => {
  const turns = createTurns()
  turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  turns.start('t1', '幫我看一下這個錯誤', undefined)
  const closed = turns.close('t1')
  expect(closed).toBeDefined()
  const out = turns.settle(closed as NonNullable<typeof closed>, 'answer', false)
  expect(out.auto).toBeUndefined()
  expect(out.remind.map(m => [m.from, m.id])).toEqual([[OWNER, A]])
})

test('#3908 只剩內文的信併進忙碌當輪：不自動寄整段，改逐封提醒', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  turns.expect('順便看這件', { from: OWNER, id: A })
  const note = turns.appended('順便看這件', true, undefined)
  expect(note).toContain(`reply_to=${A}`)
  const closed = turns.close('t1')
  const out = turns.settle(closed as NonNullable<typeof closed>, 'answer', false)
  expect(out.auto).toBeUndefined()
  expect(out.remind.map(m => m.id)).toEqual([A])
})

test('#3908 同一句短話連寄兩封：各開一輪，各自追自己那封', () => {
  const turns = createTurns()
  turns.expect('繼續', { from: OWNER, id: A })
  turns.expect('繼續', { from: OWNER, id: B })
  turns.start('t1', '繼續', undefined)
  const first = turns.settle(turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false)
  expect(first.remind.map(m => m.id)).toEqual([A])
  turns.start('t2', '繼續', undefined)
  const second = turns.settle(turns.close('t2') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false)
  expect(second.remind.map(m => m.id)).toEqual([B])
})

test('#3908 內文併進別人的那一輪開頭：不把整段回答自動寄給寄件人', () => {
  const turns = createTurns()
  turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  turns.start('t1', '先做這件\n幫我看一下這個錯誤', undefined)
  const out = turns.settle(turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false)
  expect(out.auto).toBeUndefined()
  expect(out.remind.map(m => m.id)).toEqual([A])
})

test('#3908 送出被丟掉就忘掉認信資訊：之後同樣文字開一輪不自動回', () => {
  const turns = createTurns()
  const entry = turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  if (entry) turns.forget(entry)
  turns.start('t1', '幫我看一下這個錯誤', undefined)
  expect(turns.close('t1')).toBeUndefined()
})

test('#3908 只剩內文的信已用 asn_send 回過：不再提醒', () => {
  const turns = createTurns()
  turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  turns.start('t1', '幫我看一下這個錯誤', undefined)
  turns.replied({ to: OWNER, replyTo: A })
  const out = turns.settle(turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false)
  expect(out.auto).toBeUndefined()
  expect(out.remind).toEqual([])
})

const OWNER_MAIL = { from: 'u:ab12cd', id: A }
const PARTNER_MAIL = { from: 'W/甲', id: B }

test('本人的信：提示只講一種寄法並明講擇一，不說整段回答不會寄，也不再叫他用 asn_send', () => {
  for (const text of [mergedNote([OWNER_MAIL]), remindText([OWNER_MAIL])]) {
    expect(text).toContain('擇一，兩種都用他會收到兩次')
    expect(text).toContain('```asn <編號>')
    expect(text).not.toContain('整段回答不會自動寄給任何人')
    expect(text).not.toContain('asn_send')
    expect(text).toContain(`reply_to=${A}`)
  }
})

test('夥伴的信：照舊逐封用 asn_send，不帶本人那一行', () => {
  for (const text of [mergedNote([PARTNER_MAIL]), remindText([PARTNER_MAIL])]) {
    expect(text).toContain('夥伴的信整段回答不會自動寄出，請逐封用 asn_send 回（帶 reply_to）')
    expect(text).not.toContain('擇一')
    expect(text).not.toContain('```asn')
  }
})

test('本人與夥伴的信混在一輪：夥伴走 asn_send、本人只走區段，整段不會寄的說法只對夥伴', () => {
  for (const text of [mergedNote([OWNER_MAIL, PARTNER_MAIL]), remindText([OWNER_MAIL, PARTNER_MAIL])]) {
    expect(text).toContain('夥伴的信整段回答不會自動寄出')
    expect(text).toContain('擇一，兩種都用他會收到兩次')
    expect(text).not.toContain('整段回答不會自動寄給任何人')
    expect(text).not.toContain('也可以用 asn_send')
    expect(text).toContain(`reply_to=${A}`)
    expect(text).toContain(`reply_to=${B}`)
  }
})
