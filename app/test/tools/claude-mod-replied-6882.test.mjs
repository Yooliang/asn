import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createTurns } from '../../../plugins/claude-mod/hooks/turns.ts'

registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\/[a-z]+$/.test(spec) && ctx.parentURL?.includes('/claude-mod/hooks/') ? `${spec}.ts` : spec, ctx),
})
const { register } = await import('../../../plugins/claude-mod/hooks/register.ts')

const [A, B, C, D] = [1, 2, 3, 4].map(n => `${String(n).repeat(8)}-2222-3333-4444-555555555555`)
const JIA = 'W/甲'
const YI = 'W/乙'
const ids = list => list.map(m => m.id)

const merge = (turns, from, id) => {
  turns.expect(`編號 ${id} 的內文`, { from, id })
  turns.appended(`編號 ${id} 的內文`, true, undefined)
}
const finish = (turns, turnId) => turns.settle(turns.close(turnId), 'answer', false)

test('#6882 已經進到視窗、還沒併帳的信：回過同一個人就一併清掉；還沒進視窗的不清', () => {
  for (const [seen, left] of [[true, []], [false, [B]]]) {
    const turns = createTurns()
    turns.start('t1', '正在做的事', undefined)
    merge(turns, JIA, A)
    turns.expect(`編號 ${B} 的內文`, { from: JIA, id: B })
    if (seen) turns.toolDone()
    turns.replied({ to: JIA, replyTo: A })
    turns.toolDone()
    assert.deepEqual(ids(finish(turns, 't1').remind), left, seen ? '進了視窗' : '還沒進視窗')
  }
})

test('#6882 提醒送不出去時，已經回過的不再通知，別人沒回的照樣交回', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, JIA, A)
  merge(turns, YI, B)
  const { remind } = finish(turns, 't1')
  assert.deepEqual(ids(remind), [A, B])
  turns.replied({ to: JIA, replyTo: A })
  assert.deepEqual(ids(turns.giveUp(remind)), [B])
})

test('#6882 寄給乙卻帶甲那封的編號：只清指到的那封，甲、乙其餘的都還要提醒', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, JIA, A)
  merge(turns, JIA, B)
  merge(turns, YI, C)
  merge(turns, YI, D)
  turns.replied({ to: YI, replyTo: A })
  assert.deepEqual(ids(finish(turns, 't1').remind), [B, C, D])
})

const mail = (from, id) => [
  `[RELAY 來信] trust=member from=${from} to=T-丙 id=${id} engine=claude reply=yes`,
  '寄件人：假的寄件人',
  `【要回信】回信位址=${from} 信件編號=${id}：請用 asn_send 寄回。`,
  `編號 ${id} 的內文`,
].join('\n')

function plugin() {
  const handlers = []
  const on = (event, ...rest) => {
    handlers.push({ event, tool: rest.length > 1 ? rest[0].tool : undefined, fn: rest.at(-1) })
    return { catch: () => {} }
  }
  register(on, { asn_cli_path: 'C:/ASN/asn-cli.exe' })
  const submitted = []
  const $ = {
    env: { get: async () => 'C:/Users/假的' },
    fs: { read: async () => '{}', write: async () => {}, stat: async () => ({}) },
    store: { get: async () => undefined, set: async () => {} },
    session: { id: () => 's1', model: () => '', usage: () => undefined },
    ui: { log: () => {} },
    clock: { sleep: async () => {} },
    process: { run: async () => ({ exitCode: 0, stdout: 'sent id=1', stderr: '' }) },
    prompt: { submit: async ({ text }) => { submitted.push(text); return {} } },
    plugin: { root: 'C:/假的外掛' },
  }
  const fire = async (event, e) => {
    const chain = handlers.filter(h => h.event === event && (h.tool === undefined || h.tool === e.tool))
    const run = i => (i < chain.length ? chain[i].fn($, e, () => run(i + 1)) : {})
    return run(0)
  }
  return { fire, submitted }
}

for (const [way, call] of [
  ['asn_send', { tool: 'mcp__asn__asn_send', to: JIA, body: '好了', expects_reply: false, reply_to: A }],
  ['命令列', { tool: 'Bash', command: `asn-cli send --to ${JIA} --reply-to ${A} --body ok --no-reply` }],
]) {
  test(`#6882 外掛接線：${way} 由主迴圈寄，同一個人的信整批清；子代理寄，只清它指到的那封`, async () => {
    for (const [agentId, left] of [[undefined, []], ['子代理', [B, C]]]) {
      const p = plugin()
      await p.fire('turn.start', { turnId: 't1', text: '正在做的事' })
      for (const id of [A, B, C]) {
        await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, id) })
        await p.fire('session.append', { uuid: id, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, id) }] } })
      }
      await p.fire('tool.call', { ...call, ...(agentId ? { agentId } : {}) })
      await p.fire('turn.complete', { turnId: 't1', reason: 'answer', answer: '做完了' })
      await new Promise(done => setImmediate(done))
      const asked = p.submitted.join('\n')
      assert.deepEqual([A, B, C].filter(id => asked.includes(id)), left, agentId ?? '主迴圈')
    }
  })
}
