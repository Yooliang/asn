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
const said = replied => ({ answers: new Map([A, B, C, D].map(id => [id, replied.includes(id) ? 'replied' : 'open'])) })
const finish = (turns, turnId, replied = []) => turns.settle(turns.close(turnId), 'answer', false, said(replied))

test('#6882 收發室說回過的信不再提醒；沒進視窗的信不在這一輪的帳上', () => {
  for (const [seen, left] of [[true, []], [false, [B]]]) {
    const turns = createTurns()
    turns.start('t1', '正在做的事', undefined)
    merge(turns, JIA, A)
    turns.expect(`編號 ${B} 的內文`, { from: JIA, id: B })
    if (seen) turns.toolDone()
    turns.toolDone()
    assert.deepEqual(ids(finish(turns, 't1', seen ? [A, B] : [A]).remind), left, seen ? '進了視窗' : '還沒進視窗')
  }
})

test('#6882 提醒送不出去時，收發室說已回的不再通知，別人沒回的照樣交回', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, JIA, A)
  merge(turns, YI, B)
  const { remind } = finish(turns, 't1')
  assert.deepEqual(ids(remind), [A, B])
  assert.deepEqual(ids(turns.giveUp(remind, said([A]).answers)), [B])
})

test('#6882 收發室只說指到的那封已回：甲、乙其餘的都還要提醒', () => {
  const turns = createTurns()
  turns.start('t1', '正在做的事', undefined)
  merge(turns, JIA, A)
  merge(turns, JIA, B)
  merge(turns, YI, C)
  merge(turns, YI, D)
  assert.deepEqual(ids(finish(turns, 't1', [A]).remind), [B, C, D])
})

const mail = (from, id) => [
  `[RELAY 來信] trust=member from=${from} to=T-丙 id=${id} engine=claude reply=yes`,
  '寄件人：假的寄件人',
  `【要回信】回信位址=${from} 信件編號=${id}：請用 asn_send 寄回。`,
  `編號 ${id} 的內文`,
].join('\n')

function plugin(done = new Set()) {
  const handlers = []
  const on = (event, ...rest) => {
    handlers.push({ event, tool: rest.length > 1 ? rest[0].tool : undefined, fn: rest.at(-1) })
    return { catch: () => {} }
  }
  register(on, { asn_cli_path: 'C:/ASN/asn-cli.exe' })
  const submitted = []
  const sends = []
  const $ = {
    env: { get: async () => 'C:/Users/假的' },
    fs: { read: async () => '{}', write: async () => {}, stat: async () => ({}) },
    store: { get: async () => undefined, set: async () => {} },
    session: { id: () => 's1', model: () => '', usage: () => undefined },
    ui: { log: () => {} },
    clock: { sleep: async () => {} },
    process: { run: async argv => (argv[1] === 'send' && sends.push(argv), argv[1] === 'replied' ? { exitCode: 0, stdout: JSON.stringify(Object.fromEntries(argv.slice(2).filter(a => !a.startsWith('--')).map(i => [i, done.has(i) ? 'replied' : 'open']))), stderr: '' } : { exitCode: 0, stdout: 'sent id=1', stderr: '' }) },
    prompt: { submit: async ({ text }) => { submitted.push(text); return {} } },
    plugin: { root: 'C:/假的外掛' },
  }
  const fire = async (event, e) => {
    const chain = handlers.filter(h => h.event === event && (h.tool === undefined || h.tool === e.tool))
    const run = i => (i < chain.length ? chain[i].fn($, e, () => run(i + 1)) : {})
    return run(0)
  }
  const setRun = fn => { $.process.run = fn }
  const setSubmit = fn => { $.prompt.submit = fn }
  const merged = async (event, e) => {
    const chain = handlers.filter(h => h.event === event && (h.tool === undefined || h.tool === e.tool))
    const run = (i, ev) => (i < chain.length ? chain[i].fn($, ev, e2 => run(i + 1, e2)) : ev)
    const out = await run(0, e)
    return out?.message?.content?.map(b => b.text ?? '').join('') ?? ''
  }
  return { fire, submitted, setRun, setSubmit, merged, sends }
}

for (const [way, call] of [
  ['asn_send', { tool: 'mcp__asn__asn_send', to: JIA, body: '好了', expects_reply: false, reply_to: A }],
  ['命令列', { tool: 'Bash', command: `asn-cli send --to ${JIA} --reply-to ${A} --body ok --no-reply` }],
]) {
  test(`#6882 外掛接線：${way} 寄完後收尾只聽收發室——它說三封都回了就不提醒，只說一封就提醒其餘`, async () => {
    for (const [marked, left] of [[[A, B, C], []], [[A], [B, C]]]) {
      const p = plugin(new Set(marked))
      await p.fire('turn.start', { turnId: 't1', text: '正在做的事' })
      for (const id of [A, B, C]) {
        await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, id) })
        await p.fire('session.append', { uuid: id, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, id) }] } })
      }
      await p.fire('tool.call', call)
      await p.fire('turn.complete', { turnId: 't1', reason: 'answer', answer: '做完了' })
      await new Promise(done => setImmediate(done))
      const asked = p.submitted.join('\n')
      assert.deepEqual([A, B, C].filter(id => asked.includes(id)), left)
    }
  })
}

test('#6882 收發室舊版沒有問回信的子命令：收尾照舊當沒回提醒，不拋錯', async () => {
  const p = plugin()
  p.setRun(async argv => (argv[1] === 'replied' ? { exitCode: 1, stdout: '', stderr: '不認得的子命令 replied' } : { exitCode: 0, stdout: 'sent id=1', stderr: '' }))
  await p.fire('turn.start', { turnId: 't1', text: '正在做的事' })
  await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, A) })
  await p.fire('session.append', { uuid: A, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, A) }] } })
  await p.fire('turn.complete', { turnId: 't1', reason: 'answer', answer: '做完了' })
  await new Promise(done => setImmediate(done))
  assert.ok(p.submitted.join('\n').includes(A), '舊版當沒回：照提醒')
})

test('#6882 回合內併進來的提示也問收發室：已回的那封不再列進「插進了新訊息」', async () => {
  const p = plugin(new Set([A]))
  await p.fire('turn.start', { turnId: 't1', text: '正在做的事' })
  await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, A) })
  await p.fire('session.append', { uuid: A, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, A) }] } })
  await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, B) })
  const note = await p.merged('session.append', { uuid: B, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, B) }] } })
  assert.ok(note.includes('這一輪插進了新訊息'), note)
  assert.ok(note.includes(`reply_to=${B}`), note)
  assert.ok(!note.includes(`reply_to=${A}`), note)
})

test('#6882 回合內提示：收發室說都沒回就都列；問不到（舊版）也照列，不拋錯', async () => {
  for (const old of [false, true]) {
    const p = plugin()
    if (old) p.setRun(async () => ({ exitCode: 1, stdout: '', stderr: '不認得的子命令 replied' }))
    await p.fire('turn.start', { turnId: 't1', text: '正在做的事' })
    await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, A) })
    await p.fire('session.append', { uuid: A, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, A) }] } })
    await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, B) })
    const note = await p.merged('session.append', { uuid: B, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, B) }] } })
    assert.ok(note.includes(`reply_to=${A}`) && note.includes(`reply_to=${B}`), note)
  }
})

test('#6882 已用 asn_send 回過、但收發室問不到：不把整段答案再自動寄一次，改提醒', async () => {
  for (const [name, answer, again] of [['已回', { exitCode: 0, stdout: JSON.stringify({ [A]: 'replied' }), stderr: '' }, 1], ['舊版', { exitCode: 1, stdout: '', stderr: '不認得的子命令 replied' }, 1], ['連不上', { exitCode: 4, stdout: '', stderr: '錯誤' }, 1], ['查無', { exitCode: 0, stdout: JSON.stringify({ [A]: 'unknown' }), stderr: '' }, 1]]) {
    const p = plugin()
    p.setRun(async argv => (argv[1] === 'replied' ? answer : (p.sends.push(argv), { exitCode: 0, stdout: 'sent id=1', stderr: '' })))
    await p.fire('turn.start', { turnId: 't1', text: mail(JIA, A) })
    await p.fire('tool.call', { tool: 'mcp__asn__asn_send', to: JIA, body: '回覆', expects_reply: false, reply_to: A })
    await p.fire('turn.complete', { turnId: 't1', reason: 'answer', answer: '最後的答案' })
    await new Promise(done => setImmediate(done))
    assert.equal(p.sends.length, again, name)
  }
})

test('#6145 提醒送不出去時重新問收發室：這中間回過了就不寄漏回通知', async () => {
  const p = plugin()
  const sends = []
  let dropped = false
  p.setRun(async argv => {
    if (argv[1] === 'replied') return { exitCode: 0, stdout: JSON.stringify({ [A]: dropped ? 'replied' : 'open' }), stderr: '' }
    if (argv[1] === 'send') sends.push(argv)
    return { exitCode: 0, stdout: 'sent id=1', stderr: '' }
  })
  p.setSubmit(async () => { dropped = true; return { drop: '忙' } })
  await p.fire('turn.start', { turnId: 't1', text: '正在做的事' })
  await p.fire('prompt.submit', { origin: { kind: 'composer' }, turnId: 't1', text: mail(JIA, A) })
  await p.fire('session.append', { uuid: A, door: 'prompt', message: { name: 'queued_command', content: [{ type: 'text', text: mail(JIA, A) }] } })
  await p.fire('turn.complete', { turnId: 't1', reason: 'answer', answer: '做完了' })
  await new Promise(done => setTimeout(done, 50))
  assert.ok(dropped, '提醒有送出過')
  assert.deepEqual(sends, [])
})
