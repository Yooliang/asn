// #2871 的冒煙情境本身要排對：邀請建的雲端代理（名單成員節點種類 other、machine 寫「雲端代理」、視窗引擎 claude）、沒有任何電腦設定可以開放遠端管理；
// 電腦版與手機版各有在線、離線，另有自己電腦上的 Claude 視窗當對照（沒有雲端標示，「管理」選單照樣可按）。真正開頁面點選單的部分由 npm run smoke:ui 跑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { BAR_PROBES, SCENARIOS, barProbeSource, injectSource, probeKind, probeSource, tableFor } from '../smoke/smoke-lib.mjs'
import { MCHAT_PROBES } from '../smoke/smoke-fixtures.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'

const SCENARIO_MAP = new Map(SCENARIOS.map(s => [s.name, s]))   // 情境名稱是冒煙情境的鍵，不是夥伴名字；用 Map 取，不拿名字比對（#2479）
const byName = n => SCENARIO_MAP.get(n)
const invokeIn = async (scenario, cmd) => {
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(scenario)), ctx)
  return ctx.__TAURI__.core.invoke(cmd)
}

test('雲端代理的四個冒煙情境都在，電腦版與手機版、在線與離線各一，都附截圖', () => {
  for (const n of ['list-bar-cloud', 'list-bar-cloud-offline', 'm-chat-cloud', 'm-chat-cloud-offline']) {
    const s = byName(n)
    assert.ok(s, `缺情境 ${n}`)
    assert.equal(s.shot, `${n}.png`, `${n} 要存截圖（改前改後對照用）`)
    assert.doesNotThrow(() => new vm.Script(probeSource(s.probe)), n)
  }
  assert.equal(probeKind(byName('list-bar-cloud').probe), '大按鈕檢查')
  assert.equal(probeKind(byName('m-chat-cloud').probe), '手機對話頁檢查')
  assert.ok(byName('list-bar-own-menu'), '自己電腦上的 Claude 視窗的對照情境')
})

test('雲端代理的假名單是線上真實形狀，轉成夥伴就帶 cloudNode；沒有任何電腦設定', async () => {
  for (const [name, call, listCmd] of [['list-bar-cloud', 'relay_launchers', 'relay_list'], ['list-bar-cloud-offline', 'relay_launchers', 'relay_list'], ['m-chat-cloud', 'android_launchers', 'relay_list'], ['m-chat-cloud-offline', 'android_launchers', 'relay_list']]) {
    const s = byName(name)
    assert.equal(JSON.stringify((await invokeIn(s, call)).machines), '[]', `${name}：雲端代理沒有電腦版 ASN，查不到電腦設定`)   // 假頁面是另一個 vm 環境，陣列不同源，不能直接 deepEqual
    const m = (await invokeIn(s, listCmd)).members[0]
    assert.equal(m.machine, '雲端代理', name)
    assert.equal(m.kind, 'other', name)
    const f = buildFriends([m], { selfNode: 'P', selfName: '' })[0]
    assert.equal(f.cloudNode, true, `${name}：名單成員要轉成 cloudNode`)
    assert.equal(f.engine, 'claude', `${name}：視窗引擎是 claude（改前會被當成一般視窗）`)
  }
})

test('雲端代理的期望：電腦版選單反灰且說明是「雲端代理」、手機版「⋯」不列管理項；對照組自己電腦的選單可按', () => {
  for (const p of [BAR_PROBES.cloud, BAR_PROBES.cloudOffline]) {
    assert.equal(p.manageMenu.note, '雲端代理，沒有視窗可管')
    assert.deepEqual(p.manageMenu.off, ['詳情', '改名', '關閉視窗', '換班接手', '重開', '移除'])
    assert.equal(p.bar.find(x => x[0] === 'window')[1], '前台／後台', '第 2 格不是「喚醒」')
    assert.equal(p.wake, undefined, '雲端代理沒有喚醒可點')
    assert.match(barProbeSource(p), /menu-note/, '探測真的會打開「管理」選單看說明')
  }
  assert.deepEqual(BAR_PROBES.cloudOffline.bar.find(x => x[0] === 'call'), ['call', '通話', true], '離線不能通話')
  assert.deepEqual(MCHAT_PROBES.cloud.mchat.absent, ['喚醒', '切換模型', '詳情', '改名', '關閉視窗', '換班接手', '重開', '移除'])
  assert.deepEqual(BAR_PROBES.claudeMenu.manageMenu.on, ['詳情', '改名', '關閉視窗', '換班接手'], '對照：自己電腦的 Claude 這些項目可按')
  assert.equal(byName('list-bar-own-menu').probe, BAR_PROBES.claudeMenu)
})
