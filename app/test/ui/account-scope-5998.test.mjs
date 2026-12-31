import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const sent = []
globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => { sent.push([cmd, args ?? null]); return cmd === 'bridge_status' ? { remote_launch: true } : cmd === 'auth_status' ? { signed_in: true } : null } } }
const { bridgeApi, makeAccountsApi } = await import('../../ui/lib/core/tauri.mjs')
const { SECURITY_ITEMS, SECURITY_SCOPE_TEXT, SECURITY_TEXT, securityScope } = await import('../../ui/lib/settings/security.mjs')

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const START = JSON.parse(read('../../../supabase/functions/_shared/account_security_start.json'))
const OLD_LOCAL_CMDS = ['bridge_set_remote_launch', 'bridge_set_mobile_view', 'bridge_set_perm_phone', 'acct_remote_allow_set']
const ACCOUNT_OPS = { 'bridge-launch': 'remote_launch', 'bridge-mobile-view': 'mobile_view', 'bridge-perm-phone': 'perm_phone', 'launch-remote-control': 'remote_control', 'acct-allow-switch': 'allow_switch' }

test('#5998 起始值只在後台一份檔：遠端控制與傳圖保留位置關，開新夥伴、查看終端、權限框、切換帳號開；電腦端編進同一份檔', () => {
  assert.deepEqual(START, { keep_photo_location: false, remote_launch: true, mobile_view: true, perm_phone: true, remote_control: false, allow_switch: true, screen_reading: true })
  assert.match(read('../../src-tauri/src/settings/account_security.rs'), /include_str!\("\.\.\/\.\.\/\.\.\/\.\.\/supabase\/functions\/_shared\/account_security_start\.json"\)/)
  assert.match(read('../../../supabase/functions/_shared/account_security.ts'), /import START from "\.\/account_security_start\.json"/)
  for (const f of ['../../src-tauri/src/settings/account_security.rs', '../../../supabase/functions/_shared/account_security.ts', '../../ui/lib/settings/account-security.mjs']) {
    assert.doesNotMatch(read(f), /remote_launch:\s*(true|false)|"remote_launch":\s*(true|false)/, `${f} 不另寫一份起始值`)
  }
})

test('#5998 五項開關改成全帳號：寫入一律走帳號設定（同一個指令與鍵），改完再讀這台的現況', async () => {
  sent.length = 0
  assert.deepEqual(await bridgeApi.setRemoteLaunch(true), { remote_launch: true })
  await bridgeApi.setMobileView(false)
  await bridgeApi.setPermPhone(false)
  await makeAccountsApi(async (cmd, args) => { sent.push([cmd, args ?? null]) }).allowSet(false)
  assert.deepEqual(sent, [
    ['auth_account_security_set', { key: 'remote_launch', on: true }], ['bridge_status', null],
    ['auth_account_security_set', { key: 'mobile_view', on: false }], ['bridge_status', null],
    ['auth_account_security_set', { key: 'perm_phone', on: false }], ['bridge_status', null],
    ['auth_account_security_set', { key: 'allow_switch', on: false }],
  ])
  assert.ok(!sent.some(([c]) => OLD_LOCAL_CMDS.includes(c)), '不再寫這台的本機鍵')
  const hub = read('../../ui/pages/list/launch-state.mjs')
  assert.match(hub, /authApi\.setAccountSecurity\('remote_control', on === true\)/, '遠端控制也寫帳號設定')
  assert.match(read('../../ui/pages/list/list.js'), /case 'launch-remote-control': await setRemoteControl\(value === true\); break/)
})

test('#5998 安全性頁：五項標「全帳號」，網頁自動登出也列一份；資料夾、上限、手機登入才標「僅限這台電腦」', () => {
  for (const [op, key] of Object.entries(ACCOUNT_OPS)) {
    assert.equal(securityScope(op), SECURITY_SCOPE_TEXT.account, op)
    assert.ok(key in START, key)
  }
  assert.equal(securityScope('app.web-idle'), SECURITY_SCOPE_TEXT.account)
  for (const op of ['launch-cwd-add', 'launch-max', 'known-login-ok']) assert.equal(securityScope(op), SECURITY_SCOPE_TEXT.local, op)
  assert.equal(SECURITY_ITEMS.filter(i => i.scope === 'account').length, 8)
})

test('#5998 網頁自動鎖住：安全性頁與設備頁用同一個元件、讀同一個值，不另存', async () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  const sec = panel.slice(panel.indexOf('cat === SECURITY_KEY'), panel.indexOf("catKey === 'window'"))
  assert.match(sec, /<asn-web-idle :layout="panelLayout"><\/asn-web-idle>/)
  assert.match(panel, /<template #idle><asn-web-idle :layout="deviceListLayout"><\/asn-web-idle><\/template>/)
  assert.equal(SECURITY_TEXT.webIdleHead, '網頁自動鎖住')
})

test('#7019 四支寫這台本機鍵的舊指令收掉：電腦端、畫面、測試與冒煙都找不到名字（這支除外）', () => {
  const self = fileURLToPath(import.meta.url)
  const roots = ['../../src-tauri/src', '../../ui', '../../test'].map(r => fileURLToPath(new URL(r + '/', import.meta.url)))
  const hits = []
  for (const root of roots) {
    for (const rel of fs.readdirSync(root, { recursive: true })) {
      const file = root + rel
      if (file === self || !/\.(rs|mjs|js|html|json)$/.test(file) || /[\\/]vendor[\\/]/.test(file) || !fs.statSync(file).isFile()) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const name of OLD_LOCAL_CMDS) if (new RegExp(`\\b${name}\\b`).test(text)) hits.push(`${rel}：${name}`)
    }
  }
  assert.deepEqual(hits, [])
})
