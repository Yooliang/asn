import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { injectSource } from '../smoke/smoke-inject.mjs'
import { FRAME_JS, skinJs } from '../../../site_demo/lib/page-shim.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const ORIGIN = 'http://preview.local'
const SMOKE_OVERRIDES = new Set(['app/test/smoke/probes/devname.mjs', 'app/test/smoke/probes/renameFollow.mjs', 'app/test/smoke/probes/tpConfirm.mjs', 'app/test/smoke/shots/settings-effects-lib.mjs', 'app/test/smoke/smoke-desk-term.mjs'])
const OVERRIDE = /\.invoke\s*=(?!=)/

const filesUnder = (dir, skip = () => false) => fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).flatMap(e => {
  const rel = `${dir}/${e.name}`
  if (skip(rel)) return []
  return e.isDirectory() ? filesUnder(rel, skip) : /\.(mjs|js)$/.test(e.name) ? [rel] : []
})

const overriding = files => files.filter(f => OVERRIDE.test(fs.readFileSync(path.join(repoRoot, f), 'utf8')))

test('#4389 假後台只經假主機的攔截串接：示範站與畫面程式不准自己覆寫 invoke', () => {
  const skip = rel => /\/(dist|node_modules|vendor)$/.test(rel)
  assert.deepEqual(overriding([...filesUnder('site_demo', skip), ...filesUnder('app/ui', skip)]), [], '要改回應請用 window.__smokeAround.push(async (指令, 參數, next) => …)')
})

test('#4389 冒煙裡還在自己覆寫 invoke 的檔只准減少（逐步收進假主機的攔截串接）', () => {
  const smoke = overriding(filesUnder('app/test/smoke'))
  assert.deepEqual(smoke.filter(f => !SMOKE_OVERRIDES.has(f)), [], '冒煙要攔指令也請用 window.__smokeAround，不要新增覆寫 invoke 的檔')
  assert.deepEqual([...SMOKE_OVERRIDES].filter(f => !smoke.includes(f)), [], '這幾個檔已經不覆寫了，請從 SMOKE_OVERRIDES 拿掉')
})

const boot = search => {
  const table = { relay_list: { members: [] }, store_load: { by: 'name', values: { me: JSON.stringify({ skin: 'aero' }) }, fallback: null } }
  const saved = new Map()
  const sandbox = {
    location: { origin: ORIGIN, search }, URLSearchParams, setTimeout, setInterval, clearInterval, console, Date,
    localStorage: { setItem: (k, v) => saved.set(k, v), removeItem() {} },
    addEventListener: (type, run) => (type === 'message' ? null : run()),
  }
  vm.runInNewContext(['globalThis.window = globalThis;', injectSource(table), FRAME_JS, skinJs(['aero', 'modern'])].join('\n'), sandbox)
  return { ask: (cmd, args) => sandbox.__TAURI__.core.invoke(cmd, args), sandbox, saved }
}

test('#4389 示範頁兩段攔截疊在假後台上：沒人攔的照假後台答，外框、外觀各管各的', async () => {
  const { ask, sandbox, saved } = boot('?skin=modern&frame=0')
  assert.equal(saved.get('asnSkin'), 'modern', '開機前讀的是本機偏好，網址帶的外觀這裡也要給')
  assert.deepEqual(JSON.parse(JSON.stringify(await ask('relay_list'))), { members: [] })
  assert.equal(await ask('frame_native'), true)
  assert.equal(JSON.parse(await ask('store_load', { name: 'me' })).skin, 'modern', '網址帶外觀時蓋掉存檔裡的')
  await assert.rejects(ask('沒有這個指令'), /not found/)
  assert.deepEqual([...sandbox.__smokeMissing], ['沒有這個指令'])
})
