import { expect, mock, test } from 'claude-code/testing'
import { answerReplied, noteSent, type Fake } from './fake-cli.test'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const ROOM = 'dm-0a1b2c3d4e5f60718293'
const OTHER = 'dm-00000000000000000001'
const OWNER = 'u:ab12cd'
const CLI = 'C:/ASN/asn-cli.exe'
const OPT = { options: { asn_cli_path: CLI } }
const OLD_CLI = { exitCode: 1, stdout: '', stderr: '不認得的參數 --pair\n用法：…' }

const letter = ({ from = 'W/甲', trust = 'member', id = A, room = ROOM, seq = 7, reply = '是' } = {}) =>
  `[ASN_HEAD]\n寄件人：x\n信任等級：${trust}\n回信位址：${from}\n房間編號：${room}\n房間序號：${seq}\n收件人：C\n信件編號：${id}\n要回信：${reply}\n[ASN_HEAD_END]\n\n[ASN_BODY]\n請處理 ${id}\n[ASN_BODY_END]`
const owner = (more = {}) => letter({ from: OWNER, trust: 'owner', ...more })
const block = (body: string, id: string) => `\`\`\`asn ${id}\n${body}\n\`\`\``
const inRoom = (body: string, id: string, room = ROOM) => [CLI, 'send', '--pair', room, '--body', body, '--no-reply', '--reply-to', id]
const byName = (body: string, id: string, to = 'W/甲') => [CLI, 'send', '--to', to, '--body', body, '--no-reply', '--reply-to', id]

const rig = async ($: any, on: any) => {
  const ran: string[][] = []
  const logs: string[] = []
  const replied = new Set<string>()
  const state: { room?: Fake; control?: string } = {}
  const clock = mock.clock(on, { now: Date.now() })
  mock.store(on)
  on('env.get', (_: unknown, e: { name: string }) => ({ value: /^ASN_/.test(e.name) ? 'H-收發室' : 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (!/[\\/]control[\\/]/.test(e.path)) return { value: '{"version":"1.0.0"}' } as never
    if (state.control === undefined) throw new Error('ENOENT')
    return { value: state.control } as never
  })
  on('fs.write', () => ({ value: undefined }) as never)
  on('ui.log', (_: unknown, e: { text: string }) => {
    logs.push(e.text)
    return { value: undefined } as never
  })
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  on('session.append', (_: unknown, e: any, next: any) => next(e))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const asked = answerReplied(e.argv, replied)
    if (asked) return { value: asked } as never
    ran.push([...e.argv])
    if (state.room && e.argv.includes('--pair')) return { value: state.room } as never
    noteSent(e.argv, replied)
    return { value: { exitCode: 0, stdout: 'sent id=1\n', stderr: '' } } as never
  })
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  return { ran, logs, replied, state, clock }
}

let serial = 0
const say = async ($: any, text: string) => {
  await $.session.append({ message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] }, door: 'response', origin: { kind: 'model', model: 'm' }, uuid: `r-${++serial}` })
  await new Promise(res => setTimeout(res, 20))
}
const queued = ($: any, text: string) =>
  $.session.append({ message: { type: 'attachment', name: 'queued_command', role: 'user', content: [{ type: 'text', text }] }, door: 'delivery', origin: { kind: 'engine' }, uuid: `q-${++serial}` })
const start = ($: any, text: string, turnId = 't1') => $.turn.start({ text, turnId })
const done = async ($: any, answer: string, turnId = 't1') => {
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [] } as never)
  await $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer' })
}
const tool = async ($: any, input: object) => JSON.stringify(await $.tool.call({ tool: 'mcp__asn__asn_send', expects_reply: false, ...input } as never))

test('#9412 信上有房間編號：自動回信寄進房間', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, letter())
  await done($, '處理好了')
  expect(r.ran).toEqual([inRoom('處理好了', A)])
})

test('#9412 房間那條確定沒寄出（asn-cli 太舊、不在那個房間）：改寄回信位址，記一行；不確定的不重寄，原因寫進記錄', OPT, async ($, on) => {
  const r = await rig($, on)
  for (const [says, ran, log] of [
    [OLD_CLI, [inRoom('ok', A), byName('ok', A)], '改寄回信位址：不認得的參數 --pair'],
    [{ exitCode: 3, stdout: '', stderr: '你不在這段一對一對話裡' }, [inRoom('ok', A), byName('ok', A)], '改寄回信位址：你不在這段一對一對話裡'],
    [{ exitCode: 4, stdout: '', stderr: '錯誤：連不上' }, [inRoom('ok', A)], '自動回信失敗（exit 4）：錯誤：連不上'],
  ] as const) {
    r.state.room = says
    r.ran.length = r.logs.length = 0
    r.replied.clear()
    await start($, letter())
    await done($, 'ok')
    expect(r.ran).toEqual(ran as never)
    expect(r.logs.join('\n')).toContain(log)
  }
})

test('#9412 asn_send 給一對一房間編號、asn-cli 太舊：講要更新，沒有寄出', OPT, async ($, on) => {
  const r = await rig($, on)
  r.state.room = OLD_CLI
  const said = await tool($, { room: ROOM, body: 'hi' })
  expect(said).toContain('太舊')
  expect(said).toContain('"isError":true')
  expect(r.ran.length).toBe(1)
})

test('#9412 這一輪用 asn_send 寄進那個房間、沒帶回哪一封：當作回過了，做完不再自動寄一封；寄到別的房間不算', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, letter())
  await tool($, { room: ROOM, body: '我回了' })
  await done($, '做完了')
  expect(r.ran).toEqual([[CLI, 'send', '--pair', ROOM, '--body', '我回了', '--no-reply']])
  await start($, letter({ id: B, seq: 9 }), 't2')
  await tool($, { room: OTHER, body: '問別人' })
  await done($, '做完了', 't2')
  expect(r.ran.slice(2)).toEqual([inRoom('做完了', B)])
})

test('#9412 本人的信：區段寄進房間；同一句再用 asn_send 帶房間和序號不會寄兩次', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, owner({ seq: 8 }))
  await say($, block('在', A))
  expect(await tool($, { room: ROOM, body: '在', reply_to: '8' })).toContain('已寄過')
  expect(r.ran).toEqual([inRoom('在', A)])
})

test('#9412 區段的編號帶成上一輪夥伴的信：照舊寄給本人，不會寄進那位夥伴的房間', OPT, async ($, on) => {
  const r = await rig($, on)
  await start($, letter({ id: B, room: OTHER }))
  await done($, '好', 't1')
  await start($, owner(), 't2')
  await say($, block('只給你看', B))
  expect(r.ran).toEqual([inRoom('好', B, OTHER), byName('只給你看', B, OWNER)])
})

const midTurn = {
  貼上去的: ($: any) => $.prompt.submit({ text: owner(), turnId: 't1', wait: false, origin: { kind: 'composer' } }),
  從手機送進來的: async (_: any, r: Awaited<ReturnType<typeof rig>>) => {
    r.state.control = JSON.stringify({ id: 'c-1', op: 'submit', text: owner(), at: Date.now() + 5, mail: { from: OWNER, id: A } })
    await r.clock.advance(1600)
  },
  收發室代送的: ($: any) => queued($, `<cross-session-message from="x" from-name="H-收發室">\n${owner()}\n</cross-session-message>`),
}
for (const [how, arrive] of Object.entries(midTurn))
  test(`#9412 忙的時候才到的信也記得在哪個房間：${how}`, OPT, async ($, on) => {
    const r = await rig($, on)
    await start($, '先做別的')
    await arrive($, r)
    await $.tool.call({ tool: 'Read', path: '/x' } as never)
    await say($, block('在', A))
    expect(r.ran).toEqual([inRoom('在', A)])
  })
