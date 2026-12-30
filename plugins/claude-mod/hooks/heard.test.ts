import { expect, mock, test } from 'claude-code/testing'
import { REPLY_LOOK_MS, REPLY_LOOKS } from './control'

type Doc = { effort?: string; control?: { id: string; ok: boolean; detail: string } }
const out = (text: string) => `<local-command-stdout>${text}</local-command-stdout>`
const typed = (command: string, args: string) => `<command-name>/${command}</command-name>\n<command-message>${command}</command-message>\n<command-args>${args}</command-args>`

const rig = async ($: any, on: any, rows: string[]) => {
  const docs: Doc[] = []
  const ran: string[] = []
  const state: { control?: string } = {}
  let serial = 0
  const clock = mock.clock(on, { now: Date.now() })
  mock.store(on)
  on('env.get', () => ({ value: 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-6' }) as never)
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (!/[\\/]control[\\/]/.test(e.path)) return { value: '{"version":"1.0.0"}' } as never
    if (state.control === undefined) throw new Error('ENOENT')
    return { value: state.control } as never
  })
  on('fs.write', (_: unknown, e: { text: string }) => {
    docs.push(JSON.parse(e.text))
    return { value: undefined } as never
  })
  on('ui.log', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.append', (_: unknown, e: any, next: any) => next(e))
  on('command.run', async (_: unknown, e: { command: string; args: string }) => {
    ran.push(`${e.command} ${e.args}`)
    for (const text of rows) await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door: 'command', uuid: `c-${++serial}` })
    return {} as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const flush = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve()
    await new Promise(r => setTimeout(r, 20))
  }
  await flush()
  const done = (extra: object = {}) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', ...extra })
  const ask = (command: string, args: string) => void (state.control = JSON.stringify({ id: 'c1', op: 'command', command, args, at: Date.now() }))
  return { ran, clock, flush, done, ask, last: () => docs[docs.length - 1] }
}

test('#7894 忙完那一刻就執行遠端的指令，子代理忙完不算；#7884 回話從對話裡拿，思考強度跟著記', async ($, on) => {
  const r = await rig($, on, [typed('effort', 'high'), out('Set effort level to high (this session only)')])
  r.ask('effort', 'high')
  await r.done({ agentId: 'a1' })
  await r.flush()
  expect(r.ran).toEqual([])
  await r.done()
  await r.flush()
  expect(r.ran).toEqual(['effort high'])
  expect(r.last()).toMatchObject({ effort: 'high', control: { id: 'c1', ok: true, detail: 'Set effort level to high (this session only)' } })
})

test('#7884 同一個指令、參數不同，或參數一樣、指令不同，都不是遠端那一筆的回話', async ($, on) => {
  const r = await rig($, on, [typed('effort', 'high'), typed('effort', 'low'), out('本人打的別的強度'), typed('model', 'high'), out('本人打的別的指令')])
  r.ask('effort', 'high')
  await r.done()
  for (let i = 0; i < REPLY_LOOKS; i++) {
    await r.flush()
    await r.clock.advance(REPLY_LOOK_MS)
  }
  await r.flush()
  expect(r.last().control).toEqual({ id: 'c1', ok: true, detail: '已執行 /effort' })
})
