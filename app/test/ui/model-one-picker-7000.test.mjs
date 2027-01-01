import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { nowText } from '../../ui/lib/launch/model-choices.mjs'
import { ACP_MODEL_HINT, partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const HOME = /^lib\/launch\/model-[a-z]+\.mjs$/
const DRAWN = [/data-pick="model"/, /op === 'model'"/, /\bop: 'model'/, /\bmodelSwitch(?:Query|Run)\(/, /key: 'model', ok: true/, /<(?:select|input)\b[^>]*v-model="[^"]*[mM]odel"[^>]*aria-label="模型"/]
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(mjs|js|html)$/.test(e.name) ? [path.join(dir, e.name)] : []))
const drawnBy = src => DRAWN.filter(re => re.test(src)).map(String)

test('#7000 切換模型只有一份畫面：lib/launch/model-*.mjs 以外的地方不准自己畫、自己送', () => {
  const all = files(UI).map(f => path.relative(UI, f).split(path.sep).join('/')).filter(f => !f.startsWith('vendor/'))
  assert.ok(all.filter(f => HOME.test(f)).length >= 8 && all.length > 200, String(all.length))
  const hits = all.filter(f => !HOME.test(f)).map(f => [f, drawnBy(fs.readFileSync(path.join(UI, f), 'utf8'))]).filter(([, h]) => h.length)
  assert.deepEqual(hits, [])
})

test('#7000 自證：別處自己畫選單、下拉、輸入框或自己送，都會被抓到', () => {
  for (const bad of [
    '<div data-pick="model">', `<label v-if="op === 'model'">`, `run({ op: 'model', input })`, 'api.modelSwitchRun({ pid })', 'transport.modelSwitchQuery(id)',
    `item: { key: 'model', ok: true, reason: '' }`, '<select v-model="form.model" aria-label="模型">', '<input type="text" v-model="form.model" aria-label="模型">',
  ]) assert.ok(drawnBy(bad).length, bad)
  assert.deepEqual(drawnBy(`<asn-model-picker v-if="modelPick.open" :friend="modelPick.friend"></asn-model-picker>`), [])
})

test('#7000 每一種能換模型的夥伴都有一條路；不能換的沒有', () => {
  const f = engine => ({ node: 'P', agent: 'x', engine })
  for (const engine of ['claude', 'pi', 'gemini', 'grok', 'agy', 'antigravity', 'acp']) {
    for (const selfNode of ['P', 'Q']) assert.equal(typeof modelSwitcherFor(f(engine), { selfNode, api: {}, local: {} })?.query, 'function', `${engine} ${partnerEngine(f(engine))}`)
  }
  for (const other of [f('codex'), { ...f('grok'), kind: 'grok' }]) assert.deepEqual([modelRoute(other, 'P'), modelSwitcherFor(other, { selfNode: 'P', api: {} })], ['', null])
})

test('#7000 沒有清單的工作者：直接自己輸入代號，寫明會跟能用的比對，不叫人再查一次', async () => {
  const s = modelSwitcherFor({ node: 'P', engine: 'acp' }, { selfNode: 'P', api: {} })
  const { state, reason, choices } = await s.query({ model: 'kimi-k3' })
  assert.deepEqual([state, reason, nowText(choices)], ['ready', '', 'kimi-k3'])
  assert.match(choices.typed.note, /沒有型號清單。可以自己輸入代號/)
  assert.doesNotMatch(choices.effect, /不會重開/)
  for (const good of ['kimi-k3', 'grok-4.6', 'a/b', 'a[b]', 'a:b@c+d', 'm'.repeat(100)]) assert.equal(choices.typed.problem(good), '', good)
  for (const bad of ['', '-x', 'a//b', 'a b', 'x;calc', '../x', 'm'.repeat(101)]) assert.equal(choices.typed.problem(bad), ACP_MODEL_HINT, bad)
  assert.deepEqual(s.request({ model: 'kimi-k3' }), { op: 'model', input: { model: 'kimi-k3' } })
})

test('#7000 夥伴操作框不再有切換模型那一段', () => {
  for (const engine of ['acp', 'pi', 'claude']) assert.deepEqual(opDialogText('model', '小甲', '', engine), { title: '切換模型', lead: '', points: [], ok: '確定', auto: false })
})
