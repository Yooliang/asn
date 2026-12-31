import { expect, test } from 'claude-code/testing'
import { createTurns, MISSED_BODY, noticeBody, type Verdict } from './turns'
import type { Reply } from './replied'

const PEER = 'w9/西川'
const OTHER = 'w9/皮皮'
const id = (n: number) => `${String(n).repeat(8)}-2222-3333-4444-555555555555`
const SIX = [1, 2, 3, 4, 5, 6]

type Turns = ReturnType<typeof createTurns>

const merge = (turns: Turns, from: string, n: number) => {
  turns.expect(`第 ${n} 則訊息的內文`, { from, id: id(n) })
  turns.appended(`第 ${n} 則訊息的內文`, true, undefined)
}

const said = (o: Record<number, Reply>): Verdict => ({ answers: new Map(Object.entries(o).map(([n, r]) => [id(Number(n)), r])) })
const all = (ns: number[], r: Reply): Verdict => said(Object.fromEntries(ns.map(n => [n, r])))

const finish = (turns: Turns, turnId: string, verdict: Verdict, reason = 'answer') =>
  turns.settle(turns.close(turnId) as NonNullable<ReturnType<Turns['close']>>, reason, false, verdict)

const sixMerged = (turns: Turns) => {
  turns.start('t1', '正在做的事', undefined)
  for (const n of SIX) merge(turns, PEER, n)
}

const remindTurn = (turns: Turns) => turns.start('t2', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)

const nothingLeft = (turns: Turns) => {
  turns.start('t9', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  expect(turns.close('t9')).toBeUndefined()
}

test('#6136 收發室說全部已回：不提醒、不通知，也不留帳', () => {
  const turns = createTurns()
  sixMerged(turns)
  const out = finish(turns, 't1', all(SIX, 'replied'))
  expect([out.remind, out.notices]).toEqual([[], []])
  nothingLeft(turns)
})

test('#6136 提醒後收發室說都已回：不通知', () => {
  const turns = createTurns()
  sixMerged(turns)
  expect(finish(turns, 't1', all(SIX, 'open')).remind.length).toBe(6)
  remindTurn(turns)
  expect(finish(turns, 't2', all(SIX, 'replied')).notices).toEqual([])
  nothingLeft(turns)
})

test('#6136 甲已回乙未回：只追乙；乙一直沒回只寄一則、帶最新那一封', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, PEER, 1)
  merge(turns, OTHER, 2)
  merge(turns, OTHER, 3)
  const verdict = said({ 1: 'replied', 2: 'open', 3: 'open' })
  expect(finish(turns, 't1', verdict).remind.map(m => m.id)).toEqual([id(2), id(3)])
  remindTurn(turns)
  expect(finish(turns, 't2', verdict).notices.map(m => [m.from, m.id])).toEqual([[OTHER, id(3)]])
  nothingLeft(turns)
})

test('#6136 收發室說只有指到的那封已回：其餘照提醒', () => {
  const turns = createTurns()
  sixMerged(turns)
  expect(finish(turns, 't1', said({ 1: 'replied', 2: 'open', 3: 'open', 4: 'open', 5: 'open', 6: 'open' })).remind.length).toBe(5)
})

test('#6136 中斷的輪次與提醒送不出去：每位寄件人一則', () => {
  const stopped = createTurns()
  sixMerged(stopped)
  expect(finish(stopped, 't1', all(SIX, 'open'), 'aborted').notices.map(m => m.id)).toEqual([id(6)])
  nothingLeft(stopped)

  const dropped = createTurns()
  sixMerged(dropped)
  const out = finish(dropped, 't1', all(SIX, 'open'))
  expect(dropped.giveUp(out.remind, all(SIX, 'open').answers).map(m => m.id)).toEqual([id(6)])
  nothingLeft(dropped)
})

test('#6934 合併的通知帶封數：每位寄件人各算各的，單封不變', () => {
  const turns = createTurns()
  sixMerged(turns)
  merge(turns, OTHER, 7)
  const open = all([...SIX, 7], 'open')
  finish(turns, 't1', open)
  remindTurn(turns)
  expect(finish(turns, 't2', open).notices).toEqual([{ from: PEER, id: id(6), count: 6 }, { from: OTHER, id: id(7), count: 1 }])

  const dropped = createTurns()
  sixMerged(dropped)
  expect(dropped.giveUp(finish(dropped, 't1', all(SIX, 'open')).remind, all(SIX, 'open').answers)).toEqual([{ from: PEER, id: id(6), count: 6 }])

  expect(noticeBody(MISSED_BODY, 6)).toBe('你傳來的 6 封信是在忙別的工作時插進來的，AI 沒有逐封回覆。需要回覆請再問一次，或到那個視窗查看。')
  expect(noticeBody(MISSED_BODY, 1)).toBe(MISSED_BODY)
})

test('收發室與外掛看法不同：外掛看過的、說過的都不算，只聽收發室——同一批信，答已回就清、答未回就追', () => {
  for (const [r, remind] of [['replied', 0], ['open', 6]] as const) {
    const turns = createTurns()
    sixMerged(turns)
    expect(finish(turns, 't1', all(SIX, r)).remind.length).toBe(remind)
  }
})

test('問不到時的通知：舊版、連不上、查無都不寄對外通知，也不留在帳上重複寄', () => {
  for (const why of ['old', 'down', 'gone'] as const) {
    const turns = createTurns()
    sixMerged(turns)
    const out = finish(turns, 't1', all(SIX, why), 'aborted')
    expect([out.notices, out.withheld.length]).toEqual([[], 6])
    nothingLeft(turns)
  }
})
