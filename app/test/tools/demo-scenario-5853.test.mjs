import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPreview } from '../../../site_demo/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { SCENARIO_JS } from '../../../site_demo/lib/page-shim.mjs'
import { DEFAULT_SCENARIO, SCENARIOS, SCENARIO_KEY, currentScenario } from '../../../site_demo/lib/scenarios.mjs'
import { scenarioHost } from '../../../site_demo/lib/scenario-host.mjs'
import { WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { WEB_UNSUPPORTED_TEXT, webUnsupported } from '../../ui/lib/web/web-errors.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { shellOf } from '../../ui/shells/current-shell.mjs'
import { framed } from '../helpers/framed.mjs'

const built = async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-scenario-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  return dist
}

const refusedByRealHost = async (cmd, args) => {
  const store = new Map()
  const backend = { call: async () => ({}), bytes: async () => ({ mime: 'audio/mpeg', data: new Uint8Array() }) }
  const auth = { login: async () => ({}), logout: async () => ({}), onChange: () => {}, status: () => ({ signed_in: true }) }
  const view = { available: async () => true, start: async () => ({ id: 'v1' }), send: async () => {}, pause: () => {}, stop: () => {} }
  const real = createWebHost({ backend, auth, view, releases: async () => ({}), storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) } })
  try { await real.invoke(cmd, args) } catch (e) { return String(e.message).includes(WEB_UNSUPPORTED_TEXT) }
  return false
}

const refusedByScenario = async (cmd, args) => {
  const host = scenarioHost({ invoke: async () => '原本的回應' }, WEB_SUPPORTED_COMMANDS, webUnsupported)
  try { await host.invoke(cmd, args) } catch (e) { return String(e.message).includes(WEB_UNSUPPORTED_TEXT) }
  return false
}

test('#5853 網頁版情境對每個指令的拒絕，跟真的網頁主機一致（兩張表全部加沒列的指令與群組動作）', async () => {
  const cmds = [...WEB_SUPPORTED_COMMANDS, ...WEB_UNSUPPORTED_COMMANDS, '表上沒有的指令']
  assert.ok(cmds.length > 200)
  const drift = []
  for (const cmd of cmds) {
    const args = cmd === 'relay_group' ? { action: 'group_create', body: { name: 'x' } } : {}
    if ((await refusedByRealHost(cmd, args)) !== (await refusedByScenario(cmd, args))) drift.push(cmd)
  }
  assert.deepEqual(drift, [])
  assert.equal(await refusedByScenario('term_list', {}), true)
  assert.equal(await refusedByScenario('relay_list', {}), false)
})

test('#5853 網頁版情境放行的指令原樣交給原本的主機，錯誤原樣丟出', async () => {
  const seen = []
  const host = scenarioHost({ invoke: async (cmd, args) => { seen.push([cmd, args]); if (cmd === 'relay_send') throw new Error('原本的錯'); return '原本的回應' } }, WEB_SUPPORTED_COMMANDS, webUnsupported)
  assert.equal(await host.invoke('relay_list', { a: 1 }), '原本的回應')
  await assert.rejects(host.invoke('relay_send', {}), /原本的錯/)
  assert.deepEqual(seen, [['relay_list', { a: 1 }], ['relay_send', {}]])
})

test('#5853 換上網頁情境的主機，真的 shellOf 認成網頁殼：能力表、事件通道都換成網頁版的', () => {
  const desktop = { invoke: async () => null, listen: () => {}, window: { startResizeDragging: () => {} } }
  assert.equal(shellOf({}, desktop).kind, 'desktop')
  const web = shellOf({}, scenarioHost(desktop, WEB_SUPPORTED_COMMANDS, webUnsupported))
  assert.equal(web.kind, 'web')
  assert.equal(web.isWeb, true)
  assert.equal(web.caps.bridge, false)
  assert.equal(web.caps.desktopWindow, false)
  assert.equal(scenarioHost(desktop, [], webUnsupported).window, null)
})

test('#5853 情境怎麼挑：網址參數優先、其次這個瀏覽器存的、認不得的一律回預設', () => {
  assert.deepEqual(SCENARIOS.map(s => s.id), ['desktop', 'web'])
  assert.equal(currentScenario('', null), DEFAULT_SCENARIO)
  assert.equal(currentScenario('?skin=aero', 'web'), 'web')
  assert.equal(currentScenario('?scenario=web', 'desktop'), 'web')
  assert.equal(currentScenario('?scenario=desktop', 'web'), 'desktop')
  assert.equal(currentScenario('?scenario=nope', 'nope'), DEFAULT_SCENARIO)
})

const runScenarioJs = ({ search = '', stored = null } = {}) => {
  const listeners = []
  let reloaded = 0
  const { window } = framed(SCENARIO_JS, {
    extra: {
      search,
      globals: {
        localStorage: { getItem: key => (key === SCENARIO_KEY ? stored : null) },
        addEventListener: (type, run) => listeners.push([type, run]),
        location: { search, origin: 'http://preview.local', reload: () => { reloaded += 1 } },
      },
    },
  })
  return { window, reloaded: () => reloaded, store: change => listeners.filter(([type]) => type === 'storage').forEach(([, run]) => run(change)) }
}

test('#5853 首頁載入時讀情境：網址優先、其次這個瀏覽器存的；別的分頁改了存的才重新載入，改成一樣的不重載', () => {
  assert.equal(runScenarioJs().window.__demoScenario, 'desktop')
  assert.equal(runScenarioJs({ stored: 'web' }).window.__demoScenario, 'web')
  assert.equal(runScenarioJs({ search: '?scenario=desktop', stored: 'web' }).window.__demoScenario, 'desktop')
  const page = runScenarioJs({ stored: 'desktop' })
  page.store({ key: '別的鍵', newValue: 'web' })
  page.store({ key: SCENARIO_KEY, newValue: 'desktop' })
  assert.equal(page.reloaded(), 0)
  page.store({ key: SCENARIO_KEY, newValue: 'web' })
  assert.equal(page.reloaded(), 1)
  const pinned = runScenarioJs({ search: '?scenario=web', stored: 'desktop' })
  pinned.store({ key: SCENARIO_KEY, newValue: 'desktop' })
  assert.equal(pinned.reloaded(), 0, '網址已經指定時，改存的不影響這一頁')
})

test('#5853 建置：只有首頁的頁面副本帶情境腳本與換殼模組，固定情境、目錄頁不帶；情境頁用同一份情境表', async t => {
  const dist = await built(t)
  const read = rel => fs.readFileSync(path.join(dist, rel), 'utf8')
  const { DEMO, SCREENS } = await import(`${pathToFileURL(path.join(dist, 'screens.js')).href}?t=${Date.now()}`)
  const homePage = read(DEMO.url)
  assert.match(homePage, /<script type="module" src="[^"]*scenario\.mjs"><\/script>/)
  const fake = read(`app/fake/demo-home.js`)
  assert.ok(fake.includes('__demoScenario'))
  assert.ok(fake.indexOf('__demoScenario') < fake.indexOf('asnWebStore') || !fake.includes('asnWebStore'))
  assert.ok(fake.indexOf('__demoScenario') < fake.indexOf('Object.defineProperty(window, name'), '要先取得真的儲存，頁內假儲存才不會蓋掉它')
  const other = SCREENS[0].states[0]
  assert.doesNotMatch(read(other.url), /scenario\.mjs/)
  assert.ok(!read(`app/fake/${SCREENS[0].id}-${other.id}.js`).includes('__demoScenario'))
  const entry = read('app/scenario.mjs')
  assert.match(entry, /from '\.\/lib\/web\/web-commands\.mjs'/)
  assert.match(entry, /from '\.\/lib\/web\/web-errors\.mjs'/)
  assert.equal(read('app/scenario-host.mjs'), fs.readFileSync(new URL('../../../site_demo/lib/scenario-host.mjs', import.meta.url), 'utf8'))
  assert.equal(read('scenarios.js'), fs.readFileSync(new URL('../../../site_demo/lib/scenarios.mjs', import.meta.url), 'utf8'))
  assert.match(read('scenario.html'), /<script type="module" src="scenario\.js"><\/script>/)
  assert.match(read('scenario.html'), /name="robots" content="noindex, nofollow"/)
  assert.match(read('demo.js'), /'scenario'/)
})

test('#5853 指令表只認 web-commands.mjs 一份：情境相關的程式裡沒有自己抄一份指令名', () => {
  for (const rel of ['site_demo/lib/scenario-host.mjs', 'site_demo/lib/scenarios.mjs', 'site_demo/catalog/scenario.js']) {
    const source = fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source.replaceAll("'relay_group'", ''), /['"](relay|auth|term|bridge)_[a-z_]+['"]/, rel)
  }
})
