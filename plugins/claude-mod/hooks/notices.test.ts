import { expect, test } from 'claude-code/testing'
import { createTurns, MISSED_BODY, noticeBody } from './turns'

const PEER = 'w9/西川'
const OTHER = 'w9/皮皮'
const id = (n: number) => `${String(n).repeat(8)}-2222-3333-4444-555555555555`
const SIX = [1, 2, 3, 4, 5, 6]

type Turns = ReturnType<typeof createTurns>

const merge = (turns: Turns, from: string, n: number) => {
  turns.expect(`第 ${n} 則訊息的內文`, { from, id: id(n) })
  turns.appended(`第 ${n} 則訊息的內文`, true, undefined)
}

const finish = (turns: Turns, turnId: string, reason = 'answer') =>
  turns.settle(turns.close(turnId) as NonNullable<ReturnType<Turns['close']>>, reason, false)

const sixMerged = (turns: Turns) => {
  turns.start('t1', '正在做的事', undefined)
  for (const n of SIX) merge(turns, PEER, n)
}

const remindTurn = (turns: Turns) => turns.start('t2', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)

const nothingLeft = (turns: Turns) => {
  turns.start('t9', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  expect(turns.close('t9')).toBeUndefined()
}

test('#6136 回過一次，在那之前的信全部清掉：不提醒、不通知', () => {
  const turns = createTurns()
  sixMerged(turns)
  turns.replied({ to: PEER, replyTo: id(6) })
  const out = finish(turns, 't1')
  expect([out.remind, out.notices]).toEqual([[], []])
  nothingLeft(turns)
})

test('#6136 提醒後回其中一封：其餘一起清掉', () => {
  const turns = createTurns()
  sixMerged(turns)
  expect(finish(turns, 't1').remind.length).toBe(6)
  remindTurn(turns)
  turns.replied({ to: PEER, replyTo: id(2) })
  expect(finish(turns, 't2').notices).toEqual([])
  nothingLeft(turns)
})

test('#6136 回甲不清乙；乙一直沒回只寄一則、帶最新那一封', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, PEER, 1)
  merge(turns, OTHER, 2)
  merge(turns, OTHER, 3)
  turns.replied({ to: PEER })
  expect(finish(turns, 't1').remind.map(m => m.id)).toEqual([id(2), id(3)])
  remindTurn(turns)
  expect(finish(turns, 't2').notices.map(m => [m.from, m.id])).toEqual([[OTHER, id(3)]])
  nothingLeft(turns)
})

test('#6136 回信之後才併進來的信照追；子代理寄的只清它指到的那封', () => {
  const early = createTurns()
  early.start('t1', '正在做的事', undefined)
  early.replied({ to: PEER })
  merge(early, PEER, 1)
  expect(finish(early, 't1').remind.map(m => m.id)).toEqual([id(1)])

  const sub = createTurns()
  sixMerged(sub)
  sub.replied({ to: PEER, replyTo: id(1) }, false)
  expect(finish(sub, 't1').remind.length).toBe(5)
})

test('#6136 寄給乙卻帶甲的 reply_to：只清指到的那封，甲其餘照提醒', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  for (const n of [1, 2, 3]) merge(turns, PEER, n)
  turns.replied({ to: OTHER, replyTo: id(1) })
  expect(finish(turns, 't1').remind.map(m => m.id)).toEqual([id(2), id(3)])
})

test('#6136 寄群組（to 為空）帶甲的 reply_to：只清指到的那封，甲其餘照提醒', () => {
  for (const target of [{ replyTo: id(1) }, { to: '', replyTo: id(1) }, { to: '  ', replyTo: id(1) }]) {
    const turns = createTurns()
    turns.start('t1', '正在做的事', undefined)
    for (const n of [1, 2, 3]) merge(turns, PEER, n)
    turns.replied(target)
    expect(finish(turns, 't1').remind.map(m => m.id)).toEqual([id(2), id(3)])
  }
})

test('#6136 中斷的輪次與提醒送不出去：每位寄件人一則', () => {
  const stopped = createTurns()
  sixMerged(stopped)
  expect(finish(stopped, 't1', 'aborted').notices.map(m => m.id)).toEqual([id(6)])
  nothingLeft(stopped)

  const dropped = createTurns()
  sixMerged(dropped)
  const out = finish(dropped, 't1')
  expect(dropped.giveUp(out.remind).map(m => m.id)).toEqual([id(6)])
  nothingLeft(dropped)
})

test('#6934 合併的通知帶封數：每位寄件人各算各的，單封不變', () => {
  const turns = createTurns()
  sixMerged(turns)
  merge(turns, OTHER, 7)
  finish(turns, 't1')
  remindTurn(turns)
  expect(finish(turns, 't2').notices).toEqual([{ from: PEER, id: id(6), count: 6 }, { from: OTHER, id: id(7), count: 1 }])

  const dropped = createTurns()
  sixMerged(dropped)
  expect(dropped.giveUp(finish(dropped, 't1').remind)).toEqual([{ from: PEER, id: id(6), count: 6 }])

  expect(noticeBody(MISSED_BODY, 6)).toBe('你傳來的 6 封信是在忙別的工作時插進來的，AI 沒有逐封回覆。需要回覆請再問一次，或到那個視窗查看。')
  expect(noticeBody(MISSED_BODY, 1)).toBe(MISSED_BODY)
})
