import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = name => fs.readFileSync(new URL(`../../ui/pages/m/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const cut = (src, from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a)
  assert.ok(a >= 0 && b > a, `找不到 ${from} 到 ${to} 這一段`)
  return src.slice(a, b)
}
const make = (code, name, deps) => new Function(...Object.keys(deps), `let acctEpoch = 0\n${code}\nreturn ${name}`)(...Object.values(deps))
const settle = () => new Promise(r => setImmediate(r))

function devicePage({ launchers, loaded, machines = {} }) {
  const lchData = { machines, loaded, error: '' }
  const calls = []
  const loadLaunchers = make(cut(read('use-peers-settings.mjs'), 'async function loadLaunchers(', 'function pickLaunchDevice('), 'loadLaunchers', {
    lchData, machinesByNode: m => m, launchErrorText: () => '查不到',
    mobileLaunchApi: { launchers: async () => { calls.push('launchers'); return launchers() } },
  })
  const done = async () => {}
  const open = make(cut(read('use-account-switch.mjs'), 'async function openAcctNow(', 'function pushAcctDetail('), 'openAcctNow', {
    lchData, loadLaunchers, nav: { sheet: null }, acctSw: {}, acctTabOf: () => 'devices', loadKnown: done, replaceFlow: { load: done },
    acctDevs: { value: [] }, fourthNav: { openPage: () => true }, acctPage: () => ({}), loadRoster: done, prefetchReports: done, loadAcct: done,
  })
  return { lchData, calls, open: async () => { await open(); await settle() } }
}

test('進設備頁_查過一次了還是再查，那台後來才回報的平台看得到', async () => {
  const page = devicePage({ loaded: true, machines: { pc: { platform: null } }, launchers: () => ({ pc: { platform: 'windows' } }) })
  await page.open()
  assert.deepEqual(page.calls, ['launchers'])
  assert.equal(page.lchData.machines.pc.platform, 'windows')
})

test('進設備頁_重查失敗沿用上次讀到的，不變成讀不到', async () => {
  const page = devicePage({ loaded: true, machines: { pc: { platform: 'windows' } }, launchers: () => { throw new Error('offline') } })
  await page.open()
  assert.equal(page.lchData.loaded, true)
  assert.equal(page.lchData.error, '')
  assert.equal(page.lchData.machines.pc.platform, 'windows')
})

test('進設備頁_第一次就讀不到照舊寫讀不到', async () => {
  const page = devicePage({ loaded: false, launchers: () => { throw new Error('offline') } })
  await page.open()
  assert.equal(page.lchData.loaded, false)
  assert.equal(page.lchData.error, '查不到')
})
