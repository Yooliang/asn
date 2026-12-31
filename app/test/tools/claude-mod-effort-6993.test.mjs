import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\/[a-z]+$/.test(spec) && ctx.parentURL?.includes('/claude-mod/hooks/') ? `${spec}.ts` : spec, ctx),
})
const { register } = await import('../../../plugins/claude-mod/hooks/register.ts')

const settled = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 10)) }

function plugin() {
  const handlers = []
  register((event, ...rest) => {
    handlers.push({ event, fn: rest.at(-1) })
    return { catch: () => {} }
  }, { asn_cli_path: 'C:/ASN/asn-cli.exe' })
  const docs = []
  const model = { now: 'claude-opus-5-5' }
  const $ = {
    env: { get: async key => ({ USERPROFILE: 'C:/Users/u' })[key] },
    fs: { read: async p => { if (!p.endsWith('plugin.json')) throw new Error('ENOENT'); return '{"version":"1"}' }, write: async (p, t) => { if (p.includes('/.asn/status/')) docs.push(JSON.parse(t)) }, stat: async () => undefined },
    session: { id: async () => 'sess-1', model: async () => model.now, usage: async () => ({}) },
    agent: { list: async () => [] }, clock: { sleep: async () => {}, every: () => {} },
    ui: { log: () => {} }, plugin: { root: 'R' }, process: { run: async () => ({ exitCode: 0, stdout: '' }) },
  }
  const fire = (event, e, answer) => handlers.filter(h => h.event === event).reduceRight((next, h) => ev => h.fn($, ev, next), async () => answer)(e)
  return { fire, model, effort: () => docs.at(-1)?.effort }
}

test('#6993 一輪結束時把目前的思考強度寫進狀態檔', async () => {
  const p = plugin()
  await p.fire('classic.Stop', { background_tasks: [], session_crons: [], effort: { level: 'high' } }, {})
  await settled()
  assert.equal(p.effort(), 'high')
})

test('#6993 /effort 執行完馬上更新，回覆照樣交出去；別的指令、沒換成的都不更新', async () => {
  const p = plugin()
  const said = { text: 'Set effort level to low (this session only)' }
  assert.equal(await p.fire('command.run', { command: 'effort', args: 'low' }, said), said)
  await settled()
  assert.equal(p.effort(), 'low')
  await p.fire('command.run', { command: 'review', args: '' }, { text: 'Set effort level to max' })
  await p.fire('command.run', { command: 'effort', args: 'max' }, { text: 'Not applied: 環境變數蓋掉了' })
  await settled()
  assert.equal(p.effort(), 'low')
})
