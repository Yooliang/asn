import { expect, mock, test } from 'claude-code/testing'
import { answerReplied, noteSent } from './fake-cli.test'
import { carriedMarks, createLetters, LETTERS_KEPT, mergeMarks, type LetterPlace } from './letters'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const OWNER = 'u:ab12cd'
const CLI = 'C:/ASN/asn-cli.exe'
const OPT = { options: { asn_cli_path: CLI } }
type Mark = { id: string; step: string; at?: number }
type Doc = { state: string; letters?: Mark[]; control?: { id: string; ok: boolean } }

const rig = async ($: any, on: any, o: { onDisk?: string } = {}) => {
  const writes: Doc[] = []
  const prompts: string[] = []
  const sent: string[][] = []
  const replied = new Set<string>()
  const state: { control?: string; drop?: string } = {}
  const clock = mock.clock(on, { now: Date.now() })
  mock.store(on, {})
  on('env.get', () => ({ value: 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (/[\\/]control[\\/]/.test(e.path)) {
      if (state.control === undefined) throw new Error('ENOENT')
      return { value: state.control } as never
    }
    if (/[\\/]status[\\/]/.test(e.path)) {
      if (o.onDisk === undefined) throw new Error('ENOENT')
      return { value: o.onDisk } as never
    }
    return { value: '{"version":"1.0.0"}' } as never
  })
  on('fs.write', (_: unknown, e: { text: string }) => {
    writes.push(JSON.parse(e.text))
    return { value: undefined } as never
  })
  on('ui.log', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 's1' }) as never)
  on('classic.Stop', () => ({}) as never)
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: 'ok' }))
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return (state.drop ? { drop: state.drop } : { text: e.text }) as never
  })
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const asked = answerReplied(e.argv, replied)
    if (asked) return { value: asked } as never
    sent.push(e.argv)
    noteSent(e.argv, replied)
    return { value: { exitCode: 0, stdout: 'sent id=1\n', stderr: '' } } as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  let given = 0
  const hand = async (id: string, text: string, track = true) => {
    state.control = JSON.stringify({ id: `${id}@${++given}`, op: 'submit', text, at: Date.now() + 1000, mail: { from: OWNER, id, reply: true, ...(track ? { track } : {}) } })
    await clock.advance(1600)
  }
  const marks = async () => {
    await clock.advance(1)
    return writes.at(-1)?.letters
  }
  return { writes, prompts, sent, state, clock, hand, marks }
}
const reply = ($: any, id: string) => $.tool.call({ tool: 'mcp__asn__asn_send', to: OWNER, body: '好了', expects_reply: false, reply_to: id })
const done = async ($: any, turnId: string, reason = 'answer') => {
  if (reason === 'answer') await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [] } as never)
  return $.turn.complete({ answer: '好', durationMs: 1, isAborted: reason === 'aborted', turnId, reason })
}

test('#5162 橋要求回報的信：送出去還不算進了對話，那一輪開始才寫 in，回過、做完才寫 over', OPT, async ($, on) => {
  const r = await rig($, on)
  await r.hand(A, '幫我查一下帳本這件事')
  expect(r.prompts).toEqual(['幫我查一下帳本這件事'])
  expect(await r.marks()).toBeUndefined()
  await $.turn.start({ text: '幫我查一下帳本這件事', turnId: 't1' })
  expect(await r.marks()).toEqual([{ id: A, step: 'in' }])
  await reply($, A)
  expect(await r.marks()).toEqual([{ id: A, step: 'in' }])
  await done($, 't1')
  expect(await r.marks()).toEqual([{ id: A, step: 'over' }])
})

test('#5162 做完卻還沒回本人：先不算做完，提醒那一輪結束才算', OPT, async ($, on) => {
  const r = await rig($, on)
  await r.hand(A, '幫我查一下帳本這件事')
  await $.turn.start({ text: '幫我查一下帳本這件事', turnId: 't1' })
  await done($, 't1')
  expect(await r.marks()).toEqual([{ id: A, step: 'in' }])
  const reminder = r.prompts.at(-1) as string
  expect(reminder).toContain('〔ASN 回信提醒〕')
  await $.turn.start({ text: reminder, turnId: 't2' })
  await done($, 't2')
  expect(await r.marks()).toEqual([{ id: A, step: 'over' }])
})

test('#5162 忙碌時送進來、併進當輪的兩封，各記各的', OPT, async ($, on) => {
  const r = await rig($, on)
  await $.turn.start({ text: '正在做別的事情', turnId: 't1' })
  await r.hand(A, '第一件要查的事情')
  await $.session.append({ message: { type: 'attachment', name: 'queued_command', content: [{ type: 'text', text: '第一件要查的事情' }] }, door: 'delivery', uuid: 'r1' } as never)
  expect(await r.marks()).toEqual([{ id: A, step: 'in' }])
  await reply($, A)
  await r.hand(B, '第二件要查的事情')
  await done($, 't1')
  expect(await r.marks()).toEqual([{ id: A, step: 'over' }])
  await $.turn.start({ text: '第二件要查的事情', turnId: 't2' })
  await reply($, B)
  await done($, 't2')
  expect(await r.marks()).toEqual([{ id: A, step: 'over' }, { id: B, step: 'over' }])
})

test('#5162 橋沒有要求回報（舊橋、開關關著）：狀態檔不多這一欄', OPT, async ($, on) => {
  const r = await rig($, on)
  await r.hand(A, '幫我查一下帳本這件事', false)
  await $.turn.start({ text: '幫我查一下帳本這件事', turnId: 't1' })
  await reply($, A)
  await done($, 't1')
  await r.clock.advance(1)
  expect(r.writes.some(w => 'letters' in w)).toBe(false)
})

test('#5162 沒有送進去的那封不回報；中斷的那一輪算做完', OPT, async ($, on) => {
  const r = await rig($, on)
  r.state.drop = '別的指令'
  await r.hand(A, '這一句被擋下來了')
  r.state.drop = undefined
  await r.hand(B, '這一句送進去了喔')
  await $.turn.start({ text: '這一句送進去了喔', turnId: 't1' })
  await done($, 't1', 'aborted')
  expect(await r.marks()).toEqual([{ id: B, step: 'over' }])
})

test('#5162 那一輪出錯：沒回的那封寫 fail 帶時間，不自己跟寄件人說處理出錯；橋再給一次又從頭算', OPT, async ($, on) => {
  const r = await rig($, on)
  await r.hand(A, '幫我查一下帳本這件事')
  await $.turn.start({ text: '幫我查一下帳本這件事', turnId: 't1' })
  await done($, 't1', 'error')
  const first = await r.marks()
  expect(first?.map(m => `${m.id} ${m.step} ${typeof m.at}`)).toEqual([`${A} fail number`])
  expect(r.sent).toEqual([])
  await r.clock.advance(60000)
  await r.hand(A, '幫我查一下帳本這件事')
  expect(await r.marks()).toEqual(first)
  expect(r.prompts.length).toBe(2)
  await $.turn.start({ text: '幫我查一下帳本這件事', turnId: 't2' })
  expect(await r.marks()).toEqual([{ id: A, step: 'in' }])
  await reply($, A)
  await done($, 't2')
  expect(await r.marks()).toEqual([{ id: A, step: 'over' }])
})

test('#5162 出錯以前已經回過的照樣寫 over；橋沒要求回報的，照舊跟寄件人說處理出錯', OPT, async ($, on) => {
  const r = await rig($, on)
  await r.hand(A, '幫我查一下帳本這件事')
  await $.turn.start({ text: '幫我查一下帳本這件事', turnId: 't1' })
  await reply($, A)
  await done($, 't1', 'error')
  expect(await r.marks()).toEqual([{ id: A, step: 'over' }])
  const failed = () => r.sent.map(argv => argv.join(' ')).filter(line => line.includes('這封信的處理出錯了'))
  expect(failed()).toEqual([])
  await r.hand(B, '這一封沒有要逐封回報', false)
  await $.turn.start({ text: '這一封沒有要逐封回報', turnId: 't2' })
  await done($, 't2', 'error')
  expect(failed().length).toBe(1)
  expect(failed()[0]).toContain(B)
})

test('#5162 接回同一段對話：做完的照留，做到一半的改成不知道；之後每次寫檔都還在', OPT, async ($, on) => {
  const r = await rig($, on, { onDisk: JSON.stringify({ letters: [{ id: A, step: 'over' }, { id: 'c', step: 'fail', at: 7 }, { id: B, step: 'in' }] }) })
  const want = [{ id: A, step: 'over' }, { id: 'c', step: 'fail', at: 7 }, { id: B, step: 'lost' }]
  expect(await r.marks()).toEqual(want)
  await $.turn.start({ text: '我自己打的字', turnId: 't1' })
  expect(await r.marks()).toEqual(want)
  await $.session.end({ reason: 'other', sessionId: 's1', resume: {} } as never)
  expect(await r.marks()).toEqual(want)
})

test('#5162 上次的狀態檔壞掉、沒有這一欄、欄位不對：當成沒有', () => {
  for (const text of ['', '{壞', 'null', '{}', '{"letters":3}', '{"letters":[null,{"id":1,"step":"in"},{"id":"x","step":"half"}]}']) expect(carriedMarks(text)).toEqual([])
})

test(`#5162 只留最近 ${LETTERS_KEPT} 封，同一封以最後說的為準`, () => {
  const many = Array.from({ length: LETTERS_KEPT + 5 }, (_, i) => ({ id: `m${i}`, step: 'in' as const }))
  const kept = mergeMarks(many, [{ id: 'm7', step: 'over' }])
  expect(kept.length).toBe(LETTERS_KEPT)
  expect(kept.at(-1)).toEqual({ id: 'm7', step: 'over' })
  expect(kept.filter(m => m.id === 'm7').length).toBe(1)
})

test('#5162 一直沒看到它進對話就不見了：不說做完', () => {
  const place: Record<string, LetterPlace> = { [A]: 'waiting' }
  const letters = createLetters(id => place[id] ?? 'gone')
  letters.follow(A)
  expect(letters.moved()).toEqual([])
  place[A] = 'gone'
  expect(letters.moved()).toEqual([])
  expect(letters.entered([A])).toEqual([])
})
