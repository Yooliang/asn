import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildPreview } from '../../../site_demo/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { SCENARIO_JS } from '../../../site_demo/lib/page-shim.mjs'
import { REFUSED_KEY } from '../../../site_demo/lib/scenarios.mjs'
import { clearRefusals, readRefusals, recordRefusal, refusedName, scenarioHost } from '../../../site_demo/lib/scenario-host.mjs'
import { WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { webUnsupported } from '../../ui/lib/web/web-errors.mjs'
import { framed } from '../helpers/framed.mjs'

const memory = (seed = {}) => {
  const m = new Map(Object.entries(seed))
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), raw: m }
}

test('#5853 被拒指令的記名：一般指令記指令名，群組動作連動作名一起記，內容一律不記', () => {
  assert.equal(refusedName('term_list', { secret: '不能進記錄' }), 'term_list')
  assert.equal(refusedName('relay_group', { action: 'group_create', body: { name: '不能進記錄' } }), 'relay_group:group_create')
  for (const action of ['Group', 'a'.repeat(41), '', 7, null, { x: 1 }, 'a b']) assert.equal(refusedName('relay_group', { action }), 'relay_group')
  assert.equal(refusedName('term_list', { action: 'group_create' }), 'term_list')
})

test('#5853 記錄只存名稱與次數：累加、壞資料當成空的、清除後沒有', () => {
  const store = memory()
  recordRefusal(store, REFUSED_KEY, 'term_list', {})
  recordRefusal(store, REFUSED_KEY, 'term_list', {})
  recordRefusal(store, REFUSED_KEY, 'relay_group', { action: 'group_rename', body: { name: '敏感' } })
  assert.deepEqual(readRefusals(store, REFUSED_KEY), { term_list: 2, 'relay_group:group_rename': 1 })
  assert.ok(!store.raw.get(REFUSED_KEY).includes('敏感'))
  for (const bad of ['不是 JSON', '[1,2]', 'null', '7']) assert.deepEqual(readRefusals(memory({ [REFUSED_KEY]: bad }), REFUSED_KEY), {})
  recordRefusal(memory({ [REFUSED_KEY]: '{"a":"x"}' }), REFUSED_KEY, 'a', {})
  clearRefusals(store, REFUSED_KEY)
  assert.deepEqual(readRefusals(store, REFUSED_KEY), {})
})

test('#5853 網頁情境主機：只有被拒的指令會記，放行的不記；記錄壞了也照樣拒絕並留下原因', async t => {
  const store = memory()
  const host = scenarioHost({ invoke: async () => '原本的回應' }, WEB_SUPPORTED_COMMANDS, webUnsupported, (cmd, args) => recordRefusal(store, REFUSED_KEY, cmd, args))
  await assert.rejects(host.invoke('term_list', {}), /網頁版還沒有這個功能/)
  assert.equal(await host.invoke('relay_list', {}), '原本的回應')
  assert.deepEqual(readRefusals(store, REFUSED_KEY), { term_list: 1 })

  const warned = []
  t.mock.method(console, 'warn', (...a) => warned.push(a.join(' ')))
  const broken = scenarioHost({ invoke: async () => 1 }, WEB_SUPPORTED_COMMANDS, webUnsupported, () => { throw new Error('寫不進去') })
  await assert.rejects(broken.invoke('term_list', {}), /網頁版還沒有這個功能/)
  assert.ok(warned.some(w => w.includes('寫不進去')), '記錄失敗要留下原因')
})

test('#5853 兩張指令表裡每個不支援的指令，被拒時記的名字就是指令名（群組動作除外）', async () => {
  const store = memory()
  const host = scenarioHost({ invoke: async () => 1 }, WEB_SUPPORTED_COMMANDS, webUnsupported, (cmd, args) => recordRefusal(store, REFUSED_KEY, cmd, args))
  for (const cmd of WEB_UNSUPPORTED_COMMANDS) await host.invoke(cmd, {}).catch(() => null)
  assert.deepEqual(Object.keys(readRefusals(store, REFUSED_KEY)).sort(), [...WEB_UNSUPPORTED_COMMANDS].sort())
})

test('#5853 首頁載入時留下真的儲存的參照：頁內假儲存換掉之前先抓', () => {
  const real = { getItem: () => null }
  const { window } = framed(SCENARIO_JS, { extra: { search: '', globals: { localStorage: real, addEventListener: () => {}, location: { search: '', origin: 'http://preview.local' } } } })
  assert.equal(window.__demoRealStorage, real)
})

test('#5853 建置：換殼模組接上記錄，情境頁有清單與清除鈕、讀同一份記錄函式', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-refused-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  const read = rel => fs.readFileSync(path.join(dist, rel), 'utf8')
  assert.match(read('app/scenario.mjs'), /recordRefusal\(store, REFUSED_KEY, cmd, args\)/)
  assert.match(read('app/scenario.mjs'), /clearRefusals\(store, REFUSED_KEY\)/)
  assert.match(read('scenario.html'), /class="refused-clear"/)
  assert.match(read('scenario.js'), /from '\.\/app\/scenario-host\.mjs'/)
  assert.ok(read('scenarios.js').includes(`'${REFUSED_KEY}'`))
})
