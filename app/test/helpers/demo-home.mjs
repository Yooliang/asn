import vm from 'node:vm'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeRelayApi } from '../../ui/lib/core/tauri.mjs'
import { pageShimSource } from '../../../site_demo/lib/page-shim.mjs'
import { DEFAULT_TABLE, DEMO } from '../../../site_demo/lib/screens.mjs'
import { tableAt } from '../smoke/lib/scenario-page.mjs'
import { injectSource } from '../smoke/smoke-lib.mjs'
import { fid, withTableCodes } from '../smoke/smoke-codes.mjs'

export const demoInvoke = (scenario = true) => {
  const table = withTableCodes({ ...DEFAULT_TABLE, ...tableAt({ name: 'demo-home', state: DEMO.state, page: DEMO.page }), ...DEMO.patch })
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  const ctx = vm.createContext({
    console, setTimeout, setInterval, clearInterval, URLSearchParams, URL, location: { search: '', href: 'http://demo/', origin: 'http://demo' }, localStorage: storage, sessionStorage: storage,
    addEventListener() {}, document: { addEventListener() {}, documentElement: { dataset: {} } }, HTMLElement: class {}, Element: class {},
  })
  vm.runInContext(`globalThis.window = globalThis; window.parent = window;${pageShimSource({ backend: injectSource(table), steps: [], skins: ['aero'], scenario })}`, ctx)
  return async (cmd, args) => { const r = await ctx.__TAURI__.core.invoke(cmd, args); return r === undefined ? r : JSON.parse(JSON.stringify(r)) }
}

export const demoCore = async () => {
  const invoke = demoInvoke()
  const core = new AsnCore({ transport: makeRelayApi(invoke), store: { load: async () => null, save: async () => {} }, selfNode: 'P', windowName: '測試機', pollMs: 1e9, rosterMs: 1e9, statusPollMs: 1e9, log: () => {} })
  await core.refreshRoster()
  const friend = (node, name) => core.friends.get(fid(node, name))
  const friendIds = () => new Set(core.friends.keys())
  const newcomer = before => [...core.friends.values()].find(f => !before.has(f.id))
  return { core, friend, friendIds, newcomer, invoke }
}
