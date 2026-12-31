import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { injectSource } from '../smoke/smoke-inject.mjs'
import { DEMO_REFUSED_TEXT, pageShimSource, REFUSE_JS } from '../../../site_demo/lib/page-shim.mjs'

const demoHost = table => {
  const said = []
  const ctx = vm.createContext({ console: { info: (...a) => said.push(a.join(' ')) }, setTimeout, setInterval, clearInterval, localStorage: { removeItem() {} } })
  vm.runInContext(`globalThis.window = globalThis;${injectSource(table)}\n${REFUSE_JS}`, ctx)
  return { invoke: (cmd, args) => ctx.__TAURI__.core.invoke(cmd, args), missing: ctx.__smokeMissing, said }
}
const failed = async p => { try { await p } catch (e) { return String(e?.message ?? e) } return assert.fail('應該要失敗') }

test('#7069 示範站按到沒有假資料的指令：畫面拿到一句白話，不露指令名；指令名記在主控台與檢查清單', async () => {
  const h = demoHost({ relay_list: { members: [] } })
  for (const cmd of ['relay_send', 'device_rename', 'stt_install', 'launch_cwd_browse']) {
    assert.equal(await failed(h.invoke(cmd)), DEMO_REFUSED_TEXT)
    assert.ok(h.said.some(l => l.includes(cmd)), cmd)
  }
  assert.deepEqual([...h.missing], ['relay_send', 'device_rename', 'stt_install', 'launch_cwd_browse'])
  assert.doesNotMatch(DEMO_REFUSED_TEXT, /[A-Za-z]/)
  assert.deepEqual(JSON.parse(JSON.stringify(await h.invoke('relay_list'))), { members: [] })
})

test('#7069 假資料自己安排的錯誤原樣交給畫面，不換成那句', async () => {
  const h = demoHost({ __fail: { partner_launch_local: '這個名字已經有一位夥伴在用了' } })
  assert.equal(await failed(h.invoke('partner_launch_local')), '這個名字已經有一位夥伴在用了')
})

test('#7069 每一個示範頁都接上這一層，而且緊接在假後台後面', () => {
  const shim = pageShimSource({ backend: '/* backend */', steps: [], skins: [] })
  assert.ok(shim.includes(`/* backend */\n${REFUSE_JS}`))
})
