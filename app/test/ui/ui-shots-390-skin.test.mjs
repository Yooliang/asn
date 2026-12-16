import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import { adStillSource, shotScenarioSource } from '../smoke/lib/scenario-page.mjs'
import { AD_MS } from '../../ui/lib/roster/tabs.mjs'
import { scenarioSkin, scenarioWidth, shotScenarios, storageSeedSource } from '../smoke/shots/ui-shots-lib.mjs'

const makeStorage = entries => {
  const map = new Map(Object.entries(entries))
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), clear: () => map.clear() }
}

const openTab = localStorage => {
  const ctx = vm.createContext({ localStorage, sessionStorage: makeStorage({}) })
  return skin => vm.runInContext(storageSeedSource(skin), ctx)
}

test('獨立頁開之前先寫入這個情境的外觀，上一個情境留下的本機設定不會帶過來', () => {
  const shared = makeStorage({ asnSkin: 'line', asnUsageBar: 'off' })
  openTab(shared)('aero')
  assert.equal(shared.getItem('asnSkin'), 'aero')
  assert.equal(shared.getItem('asnUsageBar'), null)
  openTab(shared)('modern')
  assert.equal(shared.getItem('asnSkin'), 'modern')
})

test('同一個分頁重新載入不會把探測中途改的設定蓋回去', () => {
  const shared = makeStorage({})
  const load = openTab(shared)
  load('aero')
  shared.setItem('asnSkin', 'line')
  load('aero')
  assert.equal(shared.getItem('asnSkin'), 'line')
})

test('畫面比對開頁時帶著依情境外觀的預寫腳本', () => {
  const standalone = shotScenarios(SCENARIOS).filter(s => !/^pages\/(m|list)\//.test(s.page))
  assert.ok(standalone.some(s => scenarioSkin(s) !== 'aero'), '要有非預設外觀的獨立頁情境')
  for (const s of standalone) assert.ok(shotScenarioSource(s).endsWith(storageSeedSource(scenarioSkin(s))), s.name)
  const driver = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(driver, /source: shotScenarioSource\(sc\)/)
})

test('#4306 截圖時底部輪播停在第一則：只擋輪播那個間隔，其他定時照跑；每個情境都帶', () => {
  const calls = []
  const ctx = vm.createContext({ setInterval: (...a) => { calls.push(a); return 7 } })
  vm.runInContext(adStillSource(), ctx)
  assert.equal(ctx.setInterval(() => {}, AD_MS), 0)
  assert.deepEqual(calls, [])
  assert.equal(ctx.setInterval('其他', AD_MS + 1, '參數'), 7)
  assert.deepEqual(calls, [['其他', AD_MS + 1, '參數']])
  for (const s of shotScenarios(SCENARIOS)) assert.ok(shotScenarioSource(s).includes(adStillSource()), s.name)
  const list = fs.readFileSync(new URL('../../ui/pages/list/use-tabs-prefs.mjs', import.meta.url), 'utf8')
  assert.match(list, /setInterval\(\(\) => \{ adI\.value = nextAd\([^}]*\}, AD_MS\)/)
})

test('電腦窄版的 390 寬，三套外觀都有畫面比對情境', () => {
  const at390 = shotScenarios(SCENARIOS).filter(s => scenarioWidth(s) === 390)
  const have = new Set(at390.map(s => `${s.name}|${scenarioSkin(s)}|${s.page.split('/')[1]}`))
  const want = { list: ['roster', 'notice', 'chat-ops'] }
  for (const [page, screens] of Object.entries(want)) {
    for (const screen of screens) {
      for (const skin of ['aero', 'modern', 'line']) {
        const key = `${page}-390-${screen}-${skin}|${skin}|${page}`
        assert.ok(have.has(key), `缺 ${key}`)
      }
    }
  }
  for (const skin of ['aero', 'modern', 'line']) {
    const ops = at390.filter(s => s.probe?.width390 === 'chat-ops' && scenarioSkin(s) === skin)
    assert.equal(ops.length, 1, skin + ' 要剛好一支掛開選單探測的窄版對話情境，截圖才拍得到選單開著')
    assert.ok(ops[0].state?.partnerTab && ops[0].state?.chatMsgs && ops[0].shot, ops[0].name + ' 要在夥伴對話、有訊息時存截圖')
  }
})
