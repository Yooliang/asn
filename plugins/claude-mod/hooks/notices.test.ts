import { expect, test } from 'claude-code/testing'
import { createTurns } from './turns'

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

const reminded = (turns: Turns) => {
  sixMerged(turns)
  const out = finish(turns, 't1')
  turns.start('t2', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  return out
}

test('#6136 併進六封、提醒後只回其中一封：不寄任何通知，也不留到下一輪', () => {
  const turns = createTurns()
  expect(reminded(turns).remind.length).toBe(6)
  turns.replied({ to: PEER, replyTo: id(6) })
  expect(finish(turns, 't2').notices).toEqual([])
  turns.start('t3', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  expect(turns.close('t3')).toBeUndefined()
})

test('#6136 提醒後沒回：同一位寄件人只寄一則、帶最新那一封', () => {
  const turns = createTurns()
  reminded(turns)
  expect(finish(turns, 't2').notices.map(m => m.id)).toEqual([id(6)])
  turns.start('t3', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  expect(turns.close('t3')).toBeUndefined()
})

test('#6136 只帶收件人回信也算回過這位；回甲不蓋掉乙', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, PEER, 1)
  merge(turns, PEER, 2)
  merge(turns, OTHER, 3)
  merge(turns, OTHER, 4)
  finish(turns, 't1')
  turns.start('t2', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  turns.replied({ to: PEER })
  expect(finish(turns, 't2').notices.map(m => [m.from, m.id])).toEqual([[OTHER, id(4)]])
})

test('#6136 回信在那封信併進來之前、或是子代理寄的：照樣通知', () => {
  const early = createTurns()
  early.start('t1', '正在做的事', undefined)
  early.replied({ to: PEER })
  merge(early, PEER, 1)
  finish(early, 't1')
  early.start('t2', '〔ASN 回信提醒〕下面的信還沒回覆', undefined)
  expect(finish(early, 't2').notices.map(m => m.id)).toEqual([id(1)])

  const sub = createTurns()
  reminded(sub)
  sub.replied({ to: PEER }, false)
  sub.replied({ to: PEER }, false)
  const out = finish(sub, 't2')
  expect(out.notices.length).toBe(1)
})

test('#6136 中斷的輪次：回過也通知，每位寄件人一則', () => {
  const turns = createTurns()
  sixMerged(turns)
  turns.replied({ to: PEER, replyTo: id(1) })
  expect(finish(turns, 't1', 'aborted').notices.map(m => m.id)).toEqual([id(6)])
})

test('#6136 提醒送不出去：每位寄件人一則，回過的不寄，欠帳清光', () => {
  const turns = createTurns()
  sixMerged(turns)
  const out = finish(turns, 't1')
  expect(turns.giveUp(out.remind).map(m => m.id)).toEqual([id(6)])
  expect(turns.giveUp(out.remind)).toEqual([])

  const covered = createTurns()
  sixMerged(covered)
  covered.replied({ to: PEER, replyTo: id(1) })
  const rest = finish(covered, 't1')
  expect(rest.remind.length).toBe(5)
  expect(covered.giveUp(rest.remind)).toEqual([])
})
