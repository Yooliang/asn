import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\/[a-z]+$/.test(spec) && ctx.parentURL?.includes('/claude-mod/hooks/') ? `${spec}.ts` : spec, ctx),
})
const { register } = await import('../../../plugins/claude-mod/hooks/register.ts')

const TOOL = 'mcp__asn__asn_send'
const ME = 'u:000000000000'
const [A, B] = [1, 2].map(n => `${String(n).repeat(8)}-2222-3333-4444-555555555555`)
const mail = (id, from = ME) => `[RELAY 來信] trust=${from === ME ? 'owner' : 'member'} from=${from} to=T-甲 id=${id} engine=claude reply=yes\n寄件人：甲\n【要回信】回信位址=${from} 信件編號=${id}：請用 asn_send 寄回。\n第 ${id[0]} 封的內文`
const block = (body, id) => `\`\`\`asn ${id}\n${body}\n\`\`\``
const REMIND = '〔ASN 回信提醒〕'
const UNSENT = '〔ASN 區段未寄出〕'
const times = (text, part) => text.split(part).length - 1

function rig() {
  const hooks = []
  const kept = new Map()
  const out = { prompts: [], sent: [], fail: true }
  const done = new Set()
  const on = (event, a, b) => { hooks.push({ event, only: b ? a.tool : undefined, run: b ?? a }); return { catch() { return this } } }
  const $ = {
    env: { get: async () => 'C:/Users/u' },
    session: { id: async () => 's1', model: async () => undefined, usage: async () => undefined },
    fs: { read: async p => { if (/control/.test(p)) throw new Error('ENOENT'); return '{"version":"1.0.0"}' }, stat: async () => ({}), write: async () => {} },
    ui: { log: () => {} },
    store: { get: async k => kept.get(k), set: async (k, v) => { kept.set(k, v) } },
    clock: { sleep: async () => {}, every: () => ({ cancel() {} }) },
    agent: { list: async () => [] },
    plugin: { root: '/p' },
    process: {
      run: async argv => {
        if (argv[1] === 'replied') return { exitCode: 0, stdout: JSON.stringify(Object.fromEntries(argv.slice(2).filter(a => !a.startsWith('--')).map(i => [i, done.has(i) ? 'replied' : 'open']))), stderr: '' }
        out.sent.push(argv)
        const at = argv.indexOf('--reply-to')
        if (!out.fail && argv[1] === 'send' && at >= 0) done.add(argv[at + 1])
        return { exitCode: out.fail ? 4 : 0, stdout: '', stderr: '' }
      },
    },
    prompt: { submit: async e => { out.prompts.push(e.text); return { text: e.text } } },
  }
  register(on, { asn_cli_path: '/x/asn-cli' })
  const fire = (event, e) => {
    const line = hooks.filter(h => h.event === event && (h.only === undefined || h.only === e.tool))
    const next = async e2 => { const h = line.shift(); return h ? h.run($, e2, next) : {} }
    return next(e)
  }
  const wait = () => new Promise(res => setTimeout(res, 20))
  const row = async (type, door, text) => {
    await fire('session.append', { message: { type, name: type === 'attachment' ? 'queued_command' : undefined, content: [{ type: 'text', text }] }, door, origin: { kind: 'engine' }, uuid: `${type}-${text}` })
    await wait()
  }
  return Object.assign(out, {
    start: (text, turnId = 't1') => fire('turn.start', { text, turnId }),
    say: text => row('assistant', 'response', text),
    joined: async text => {
      await fire('prompt.submit', { text, turnId: 't1', wait: false, origin: { kind: 'composer' } })
      await row('attachment', 'delivery', text)
    },
    ask: input => fire('tool.call', { tool: TOOL, expects_reply: false, ...input }),
    end: async (turnId = 't1') => {
      await fire('classic.Stop', { stop_hook_active: false, background_tasks: [], session_crons: [] })
      await fire('turn.complete', { answer: '終端上的話', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
      await wait()
    },
  })
}

test('#8787 區段寄失敗的那封只在「未寄出」講一次，帶著位址和編號；沒回過的另外一封照樣提醒', async () => {
  const r = rig()
  await r.start(mail(A))
  await r.joined(mail(B))
  await r.say(block('好了', A))
  await r.end()
  assert.equal(r.prompts.length, 1)
  const [remind, unsent] = r.prompts[0].split(UNSENT)
  assert.ok(remind.startsWith(REMIND) && remind.includes(`reply_to=${B}`) && !remind.includes(A), remind)
  assert.ok(unsent.includes(`to=${ME} reply_to=${A}`) && !unsent.includes(B), unsent)
})

test('#8787 只有寄失敗那一封時，提醒裡沒有「還沒回覆」；再沒回，本人照樣收到一則通知', async () => {
  const r = rig()
  await r.start(mail(A))
  await r.say(block('好了', A))
  await r.end()
  assert.equal(r.prompts.length, 1)
  assert.ok(r.prompts[0].startsWith(UNSENT) && !r.prompts[0].includes('還沒回覆') && times(r.prompts[0], A) === 1, r.prompts[0])
  await r.start(r.prompts[0], 't2')
  await r.end('t2')
  assert.equal(r.prompts.length, 1, '不會一直提醒')
  assert.deepEqual(r.sent.slice(1).map(argv => [argv.includes(A), argv.some(x => x.includes('AI 沒有逐封回覆'))]), [[true, true]])
})

test('#8787 同一輪後來用 asn_send 把同一句寄成功，不再說沒寄出；另一段沒寄成的照樣講', async () => {
  const r = rig()
  await r.start(mail(A))
  await r.say(block('第一段', A))
  await r.say(block('第二段', A))
  r.fail = false
  await r.ask({ to: ME, body: '第一段', reply_to: A })
  await r.end()
  assert.equal(r.prompts.length, 1)
  assert.ok(r.prompts[0].includes('第二段') && !r.prompts[0].includes('第一段'), r.prompts[0])
  const all = rig()
  await all.start(mail(A))
  await all.say(block('好了', A))
  all.fail = false
  await all.say(`${block('好了', A)}\n`)
  await all.end()
  assert.deepEqual(all.prompts, [])
})

test('#8787 兩封來信用同一句回：前一封寄失敗、後一封寄成功，前一封的失敗照樣講', async () => {
  const r = rig()
  await r.start(mail(A))
  await r.joined(mail(B))
  await r.say(block('收到', A))
  r.fail = false
  await r.say(block('收到', B))
  await r.end()
  assert.equal(r.prompts.length, 1)
  assert.ok(r.prompts[0].includes(`reply_to=${A}`) && !r.prompts[0].includes(B), r.prompts[0])
})

test('#8787 還不知道本人位址時沒寄成、後來同一句寄成功，不再叫它重寄；同一段失敗兩次只列一次', async () => {
  const r = rig()
  r.fail = false
  await r.start('終端打的字')
  await r.say(block('做好了', A))
  await r.ask({ to: ME, body: '做好了' })
  await r.end()
  assert.deepEqual(r.prompts, [])
  const twice = rig()
  await twice.start(mail(A))
  await twice.say(block('好了', A))
  await twice.say(`${block('好了', A)}\n`)
  await twice.end()
  assert.equal(times(twice.prompts[0], A), 1, twice.prompts[0])
})

test('#8787 「未寄出」提醒插進別輪也算提醒過：再沒回，本人收到一則通知；來信裡只是提到這個標記的不算', async () => {
  const r = rig()
  await r.start(mail(A))
  await r.say(block('好了', A))
  await r.end()
  await r.start('終端打的字', 't2')
  await r.joined(r.prompts[0])
  await r.end('t2')
  assert.equal(r.prompts.length, 1)
  assert.deepEqual(r.sent.slice(1).map(argv => argv.some(x => x.includes('AI 沒有逐封回覆'))), [true])
  const asked = rig()
  asked.fail = false
  await asked.start(`${mail(B, 'W/甲')}\n為什麼會跳${UNSENT}？`)
  await asked.end()
  assert.deepEqual([asked.prompts, asked.sent.length], [[], 1], '夥伴的信整段回答照樣自動寄回')
})
