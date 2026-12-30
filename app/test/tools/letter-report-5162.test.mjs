import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\/[a-z]+$/.test(spec) && ctx.parentURL?.includes('/claude-mod/hooks/') ? `${spec}.ts` : spec, ctx),
})
const { register } = await import('../../../plugins/claude-mod/hooks/register.ts')
const { parseControl } = await import('../../../plugins/claude-mod/hooks/control.ts')
const { carriedMarks, createLetters } = await import('../../../plugins/claude-mod/hooks/letters.ts')
const { createTurns } = await import('../../../plugins/claude-mod/hooks/turns.ts')
const { claude: vector } = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/letter-report.json', import.meta.url), 'utf8'))
const NOW = vector.submit.plain.at
const HOME = 'C:/Users/假的'
const PATHS = { status: `${HOME}/.asn/status/${vector.sid}.json`, control: `${HOME}/.asn/control/${vector.sid}.json` }

function disk(t) {
  const files = new Map([['C:/假的外掛/.claude-plugin/plugin.json', '{"version":"9.9.9"}']])
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const spin = async () => { for (let i = 0; i < 30; i++) await new Promise(next => setImmediate(next)) }
  const window = async () => {
    const handlers = []
    register((event, ...rest) => {
      handlers.push({ event, tool: rest.length > 1 ? rest[0].tool : undefined, fn: rest.at(-1) })
      return { catch: () => {} }
    }, { asn_cli_path: 'C:/ASN/asn-cli.exe' })
    let tick
    const prompts = []
    const runs = []
    const done = new Set()
    const $ = {
      env: { get: async () => HOME },
      fs: {
        read: async p => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) },
        write: async (p, text) => void files.set(p, text),
        stat: async () => ({ kind: 'file' }),
      },
      store: { get: async () => undefined, set: async () => {} },
      session: { id: async () => vector.sid, model: async () => '', usage: async () => undefined },
      ui: { log: () => {} },
      clock: { sleep: async () => {}, every: (_ms, fn) => { tick = fn; return { cancel: () => {} } } },
      process: {
        run: async argv => {
          if (argv[1] === 'replied') return { exitCode: 0, stdout: JSON.stringify(Object.fromEntries(argv.slice(2).filter(a => !a.startsWith('--')).map(i => [i, done.has(i) ? 'replied' : 'open']))), stderr: '' }
          runs.push(argv)
          const at = argv.indexOf('--reply-to')
          if (argv[1] === 'send' && at >= 0) done.add(argv[at + 1])
          return { exitCode: 0, stdout: 'sent id=1', stderr: '' }
        },
      },
      prompt: { submit: async ({ text }) => { prompts.push(text); return {} } },
      command: { run: async () => ({}) },
      tool: { register: async () => {} },
      plugin: { root: 'C:/假的外掛' },
    }
    const fire = async (event, e) => {
      const chain = handlers.filter(h => h.event === event && (h.tool === undefined || h.tool === e.tool))
      const run = i => (i < chain.length ? chain[i].fn($, e, () => run(i + 1)) : {})
      const out = await run(0)
      await spin()
      return out
    }
    await fire('session.start', { cwd: '/' })
    return { fire, prompts, runs, poll: async () => { tick(); await spin() } }
  }
  const put = doc => files.set(PATHS.control, JSON.stringify(doc))
  const status = () => JSON.parse(files.get(PATHS.status))
  return { window, put, status }
}

const { id, text, mail } = vector.submit.followed
const marksOf = step => vector.marks.find(m => m.reads === step && m.letters).letters
const reply = { tool: 'mcp__asn__asn_send', to: mail.from, body: '好了', expects_reply: false, reply_to: id }

test('#5162 橋寫的控制檔，外掛照著回報：狀態檔的那一欄和橋讀的樣本逐字相同', async t => {
  const d = disk(t)
  const w = await d.window()
  d.put(vector.submit.followed)
  await w.poll()
  assert.deepEqual(w.prompts, [text])
  assert.equal('letters' in d.status(), false, '還沒進對話')
  await w.fire('turn.start', { turnId: 't1', text })
  assert.deepEqual(d.status().letters, marksOf('in'))
  await w.fire('tool.call', reply)
  await w.fire('turn.complete', { turnId: 't1', reason: 'answer', answer: '好' })
  assert.deepEqual(d.status().letters, marksOf('over'))
})

test('#5162 那一輪出錯：寫的和橋讀的樣本逐字相同，不自己跟寄件人說處理出錯；舊橋的照舊說', async t => {
  const d = disk(t)
  const w = await d.window()
  d.put(vector.submit.followed)
  await w.poll()
  await w.fire('turn.start', { turnId: 't1', text })
  await w.fire('turn.complete', { turnId: 't1', reason: 'error', answer: '' })
  assert.deepEqual(d.status().letters, marksOf('fail'))
  assert.equal(d.status().detail, '出錯')
  assert.deepEqual(w.runs, [])
  t.mock.timers.reset()
  const old = disk(t)
  const w2 = await old.window()
  old.put(vector.submit.plain)
  await w2.poll()
  await w2.fire('turn.start', { turnId: 't1', text })
  await w2.fire('turn.complete', { turnId: 't1', reason: 'error', answer: '' })
  assert.equal(w2.runs.length, 1)
  assert.ok(w2.runs[0].includes('這封信的處理出錯了'))
})

test('#5162 出錯後橋換一個交辦編號再給：同一個視窗真的再送一次，做完才寫 over', async t => {
  const d = disk(t)
  const w = await d.window()
  d.put({ ...vector.submit.followed, id: `${id}@1` })
  await w.poll()
  await w.fire('turn.start', { turnId: 't1', text })
  await w.fire('turn.complete', { turnId: 't1', reason: 'error', answer: '' })
  d.put({ ...vector.submit.followed, id: `${id}@2` })
  await w.poll()
  assert.deepEqual(w.prompts, [text, text])
  assert.equal(d.status().control.id, `${id}@2`)
  await w.fire('turn.start', { turnId: 't2', text })
  assert.deepEqual(d.status().letters, marksOf('in'))
  await w.fire('tool.call', reply)
  await w.fire('turn.complete', { turnId: 't2', reason: 'answer', answer: '好' })
  assert.deepEqual(d.status().letters, marksOf('over'))
})

test('#5162 同一輪併進本人兩封、只指名回了一封就出錯：沒回的那封寫 fail，不當成做完', async t => {
  const d = disk(t)
  const w = await d.window()
  const other = id.replace(/1$/, '3')
  await w.fire('turn.start', { turnId: 't1', text: '正在做別的事情' })
  for (const [n, letter] of [id, other].entries()) {
    const said = `併進來的第 ${n + 1} 件事情`
    d.put({ ...vector.submit.followed, id: `${letter}@1`, text: said, mail: { ...mail, id: letter } })
    await w.poll()
    await w.fire('session.append', { message: { type: 'attachment', name: 'queued_command', content: [{ type: 'text', text: said }] }, door: 'delivery', uuid: `r${n}` })
  }
  await w.fire('tool.call', reply)
  await w.fire('turn.complete', { turnId: 't1', reason: 'error', answer: '' })
  assert.deepEqual(d.status().letters.map(m => [m.id, m.step]).sort(), [[id, 'over'], [other, 'fail']])
  assert.deepEqual(w.runs.map(argv => argv.at(-1)), [id], '只有 AI 自己回的那一封')
})

test('#5162 那一輪收尾到一半、別的事件來問：還沒回本人的信不提早寫 over', () => {
  const turns = createTurns()
  const letters = createLetters(turns.where)
  turns.expect(text, mail)
  letters.follow(id)
  turns.start('t1', text, undefined)
  assert.deepEqual(letters.moved(), [{ id, step: 'in' }])
  const closed = turns.close('t1')
  assert.deepEqual(letters.moved(), [], '關掉那一輪到收尾之間')
  turns.settle(closed, 'answer', false, { answers: new Map([[id, 'open']]) })
  assert.deepEqual(letters.moved(), [], '等提醒那一輪')
})

test('#5162 視窗當掉又接回同一段：做到一半的改寫成不知道，不會自己說做完', async t => {
  const d = disk(t)
  const before = await d.window()
  d.put(vector.submit.followed)
  await before.poll()
  await before.fire('turn.start', { turnId: 't1', text })
  const after = await d.window()
  assert.deepEqual(d.status().letters, marksOf('lost'))
  await after.fire('turn.start', { turnId: 't2', text: '別的事' })
  await after.fire('turn.complete', { turnId: 't2', reason: 'answer', answer: '好' })
  assert.deepEqual(d.status().letters, marksOf('lost'))
})

test('#5162 舊橋的控制檔沒有要求回報：狀態檔每一次寫的都和以前一樣，沒有多出那一欄', async t => {
  const d = disk(t)
  const w = await d.window()
  d.put(vector.submit.plain)
  await w.poll()
  for (const [event, e] of [['turn.start', { turnId: 't1', text }], ['tool.call', reply], ['turn.complete', { turnId: 't1', reason: 'answer', answer: '好' }], ['session.end', {}]]) {
    await w.fire(event, e)
    assert.deepEqual(Object.keys(d.status()).sort(), ['at', 'control', 'detail', 'mailFormat', 'plugin', 'sessionId', 'state', 'turnId'], event)
  }
})

test('#5162 控制檔兩種都認得；接回時怎麼留照樣本', () => {
  assert.equal(parseControl(JSON.stringify(vector.submit.followed), NOW).mail.track, true)
  assert.equal('track' in parseControl(JSON.stringify(vector.submit.plain), NOW).mail, false)
  for (const m of vector.marks.filter(m => m.carried)) assert.equal(carriedMarks(JSON.stringify(m))[0].step, m.carried, m.name)
})
