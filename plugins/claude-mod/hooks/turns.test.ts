import { expect, test } from 'claude-code/testing'
import { createTurns, mergedNote, remindText, type Verdict } from './turns'
import type { Reply } from './replied'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const OWNER = 'u:3cda66252c34'

const said = (o: Record<string, Reply> = {}): Verdict => ({ answers: new Map(Object.entries(o)) })
const OPEN: Record<string, Reply> = { [A]: 'open', [B]: 'open' }

test('#3908 本人的信只剩內文進視窗：認信靠送出時記下的資訊，不自動寄整段、改提醒', () => {
  const turns = createTurns()
  turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  turns.start('t1', '幫我看一下這個錯誤', undefined)
  const closed = turns.close('t1')
  expect(closed).toBeDefined()
  const out = turns.settle(closed as NonNullable<typeof closed>, 'answer', false, said(OPEN))
  expect(out.auto).toBeUndefined()
  expect(out.remind.map(m => [m.from, m.id])).toEqual([[OWNER, A]])
})

test('#3908 只剩內文的信併進忙碌當輪：不自動寄整段，改逐封提醒', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  turns.expect('順便看這件', { from: OWNER, id: A })
  const merged = turns.appended('順便看這件', true, undefined)
  expect(merged).toEqual([{ from: OWNER, id: A }])
  const closed = turns.close('t1')
  const out = turns.settle(closed as NonNullable<typeof closed>, 'answer', false, said(OPEN))
  expect(out.auto).toBeUndefined()
  expect(out.remind.map(m => m.id)).toEqual([A])
})

test('#3908 同一句短話連寄兩封：各開一輪，各自追自己那封', () => {
  const turns = createTurns()
  turns.expect('繼續', { from: OWNER, id: A })
  turns.expect('繼續', { from: OWNER, id: B })
  turns.start('t1', '繼續', undefined)
  const first = turns.settle(turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false, said(OPEN))
  expect(first.remind.map(m => m.id)).toEqual([A])
  turns.start('t2', '繼續', undefined)
  const second = turns.settle(turns.close('t2') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false, said(OPEN))
  expect(second.remind.map(m => m.id)).toEqual([B])
})

test('#3908 內文併進別人的那一輪開頭：不把整段回答自動寄給寄件人', () => {
  const turns = createTurns()
  turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  turns.start('t1', '先做這件\n幫我看一下這個錯誤', undefined)
  const out = turns.settle(turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false, said(OPEN))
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

test('#3908 只剩內文的信收發室說已回：不再提醒', () => {
  const turns = createTurns()
  turns.expect('幫我看一下這個錯誤', { from: OWNER, id: A })
  turns.start('t1', '幫我看一下這個錯誤', undefined)
  const out = turns.settle(turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false, said({ [A]: 'replied' }))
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

const closeOne = (turns: ReturnType<typeof createTurns>, text = '幫我看一下這個錯誤') => {
  turns.expect(text, { from: OWNER, id: A })
  turns.start('t1', text, undefined)
  return turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>
}

test('收尾只吃收發室的答案：同一封信，已回就不提醒、未回就提醒，與外掛自己看到什麼無關', () => {
  const replied = createTurns()
  expect(replied.settle(closeOne(replied), 'answer', false, said({ [A]: 'replied' })).remind).toEqual([])
  const open = createTurns()
  expect(open.settle(closeOne(open), 'answer', false, said({ [A]: 'open' })).remind.map(m => m.id)).toEqual([A])
})

test('中斷的輪次：未回的信通知寄件人，已回的不通知', () => {
  const open = createTurns()
  const a = open.settle(closeOne(open), 'error', false, said({ [A]: 'open' }))
  expect(a.notices.map(n => n.id)).toEqual([A])
  const replied = createTurns()
  expect(replied.settle(closeOne(replied), 'error', false, said({ [A]: 'replied' })).notices).toEqual([])
})

test('問不到（舊版、連不上）與查無：提醒照舊當沒回，只提醒一次，之後的收尾不再提醒', () => {
  for (const why of ['old', 'down', 'gone'] as const) {
    const turns = createTurns()
    const out = turns.settle(closeOne(turns), 'answer', false, said({ [A]: why }))
    expect(out.remind.map(m => m.id)).toEqual([A])
    turns.start('t2', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
    const again = turns.settle(turns.close('t2') as NonNullable<ReturnType<typeof turns.close>>, 'answer', false, said({ [A]: why }))
    expect(again.remind).toEqual([])
    expect(again.withheld.map(m => m.id)).toEqual([A])
  }
})

test('問不到與查無：對外的漏回通知不寄，列在 withheld 讓視窗講白；問得到的照寄', () => {
  for (const why of ['old', 'down', 'gone'] as const) {
    const turns = createTurns()
    const out = turns.settle(closeOne(turns), 'error', false, said({ [A]: why }))
    expect(out.notices).toEqual([])
    expect(out.withheld.map(m => m.id)).toEqual([A])
  }
})

test('提醒送不出去改寄通知：問不到的不寄、已回的不寄、未回的才寄', () => {
  const t = createTurns()
  const out = t.settle(closeOne(t), 'answer', false, said({ [A]: 'open' }))
  expect(out.remind.map(m => m.id)).toEqual([A])
  expect(t.giveUp(out.remind, new Map([[A, 'open' as Reply]])).map(n => n.id)).toEqual([A])
  const u = createTurns()
  const out2 = u.settle(closeOne(u), 'answer', false, said({ [A]: 'down' }))
  expect(u.giveUp(out2.remind, new Map([[A, 'down' as Reply]]))).toEqual([])
  const v = createTurns()
  const out3 = v.settle(closeOne(v), 'answer', false, said({ [A]: 'open' }))
  expect(v.giveUp(out3.remind, new Map([[A, 'replied' as Reply]]))).toEqual([])
})

test('外掛不記帳：turns.ts 沒有 replied／answered 欄位也沒有 replied 方法', async () => {
  const src = await import('node:fs').then(fs => fs.readFileSync(new URL('./turns.ts', import.meta.url), 'utf8'))
  expect(/\breplied\s*[:=(]/.test(src)).toBe(false)
  expect(/\banswered\b/.test(src)).toBe(false)
  expect(Object.keys(createTurns()).includes('replied')).toBe(false)
})

test('外掛端收尾那幾處不讀旗標：register.ts 沒有 turns.replied、沒有 answered、收尾決定都帶收發室的答案', async () => {
  const src = await import('node:fs').then(fs => fs.readFileSync(new URL('./register.ts', import.meta.url), 'utf8'))
  expect(/turns\.replied|\.answered\b|\bi\.replied\b|auto\.replied/.test(src)).toBe(false)
  expect(src).toContain('turns.settle(')
  expect(src).toContain('answers')
})

const closePartner = (turns: ReturnType<typeof createTurns>) => {
  turns.expect('幫我看一下這個錯誤', { from: 'W/甲', id: A })
  turns.start('t1', '幫我看一下這個錯誤', undefined)
  return turns.close('t1') as NonNullable<ReturnType<typeof turns.close>>
}

test('夥伴的信：收發室答得出來才自動回；問不到或查無不自動回，改走提醒', () => {
  for (const [r, auto, remind] of [['open', true, 0], ['replied', true, 0], ['old', false, 1], ['down', false, 1], ['gone', false, 1]] as const) {
    const turns = createTurns()
    const out = turns.settle(closePartner(turns), 'answer', false, said({ [A]: r }))
    expect([r, out.auto?.id === A, out.remind.length]).toEqual([r, auto, remind])
  }
})
