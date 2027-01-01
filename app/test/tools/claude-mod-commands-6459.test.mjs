import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\/[a-z]+$/.test(spec) && ctx.parentURL?.includes('/claude-mod/hooks/') ? `${spec}.ts` : spec, ctx),
})
const { register } = await import('../../../plugins/claude-mod/hooks/register.ts')

const PATH = 'C:/Users/u/.asn/commands/sess-1.json'
const settled = async () => { for (let i = 0; i < 5; i++) { for (let j = 0; j < 40; j++) await Promise.resolve(); await new Promise(r => setTimeout(r, 5)) } }

function plugin(over = {}) {
  const handlers = []
  register((event, ...rest) => {
    handlers.push({ event, fn: rest.at(-1) })
    return { catch: () => {} }
  }, { asn_cli_path: 'C:/ASN/asn-cli.exe' })
  const files = new Map(), writes = []
  const list = { commands: [{ name: 'compact', description: '整理對話', source: 'builtin' }], reads: 0 }
  const $ = {
    env: { get: async key => ({ USERPROFILE: 'C:/Users/u' })[key] },
    fs: {
      read: async p => { if (p.endsWith('plugin.json')) return '{"version":"1.2.3"}'; if (files.has(p)) return files.get(p); throw new Error('ENOENT') },
      write: async (p, t) => { files.set(p, t); if (p === PATH) writes.push(JSON.parse(t)) }, stat: async () => undefined,
    },
    session: { id: async () => 'sess-1', model: async () => 'claude-opus-5-5', usage: async () => ({}), append: async () => {} },
    command: { list: async () => { list.reads++; return list.commands } }, config: { list: async () => [{ key: 'model', options: [{ value: 'claude-opus-5-5' }] }] },
    agent: { list: async () => [] }, clock: { sleep: () => new Promise(() => {}), every: () => ({ cancel: () => {} }) }, tool: { register: async () => {} },
    ui: { log: () => {} }, plugin: { root: 'R' }, process: { run: async () => ({ exitCode: 0, stdout: '' }) }, ...over,
  }
  const fire = (event, e, answer) => handlers.filter(h => h.event === event).reduceRight((next, h) => ev => h.fn($, ev, next), async () => answer)(e)
  return { fire, list, writes }
}

test('#6459 開窗後指令清單寫進這個對話的檔', async () => {
  const p = plugin()
  await p.fire('session.start', { source: 'startup' }, 'started')
  await settled()
  assert.equal(p.writes.length, 1)
  assert.deepEqual(p.writes[0].commands, [{ name: 'compact', description: '整理對話', source: 'builtin' }])
  assert.deepEqual([p.writes[0].sessionId, p.writes[0].plugin, p.writes[0].models], ['sess-1', 'asn@1.2.3', ['claude-opus-5-5']])
})

test('#6459 換模型、主對話一輪結束都會重看；子代理的一輪不看；沒變不重寫', async () => {
  const p = plugin()
  for (const [event, e, reads, writes] of [
    ['classic.PostModelSwitch', {}, 1, 1],
    ['turn.complete', { turnId: 't1', reason: 'completed' }, 2, 1],
    ['turn.complete', { turnId: 't2', reason: 'completed', agentId: 'a1' }, 2, 1],
  ]) {
    await p.fire(event, e, 'done')
    await settled()
    assert.deepEqual([p.list.reads, p.writes.length], [reads, writes], `${event} ${e.agentId ?? ''}`)
  }
  p.list.commands = [...p.list.commands, { name: 'asn:mail', description: '看信', source: 'plugin' }]
  await p.fire('turn.complete', { turnId: 't3', reason: 'completed' }, 'done')
  await settled()
  assert.equal(p.writes.at(-1).commands.length, 2)
})

test('#6459 讀清單卡住或這一版沒有這個介面：開窗、換模型、一輪結束照樣往下走，不寫檔', async () => {
  for (const command of [{ list: () => new Promise(() => {}) }, undefined]) {
    const p = plugin({ command }), began = performance.now()
    assert.equal(await p.fire('session.start', { source: 'startup' }, 'started'), 'started')
    assert.equal(await p.fire('classic.PostModelSwitch', {}, 'switched'), 'switched')
    await p.fire('turn.complete', { turnId: 't1', reason: 'completed' }, 'done')
    assert.ok(performance.now() - began < 1500, '不能等清單讀完或逾時（3 秒）才往下走')
    await settled()
    assert.equal(p.writes.length, 0)
  }
})
