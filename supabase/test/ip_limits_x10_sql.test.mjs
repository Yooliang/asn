// 每 IP 限流提高至 10 倍（20261223600000_ip_limits_x10.sql，#6714）：
// 靜態：四支函式與現行本體只差限流數字（100／100／100／6000 與 300）；回復檔換回現行本體；只授權 service_role。
// LINE 登入每 IP 上限在 _shared/liff_login.ts：60→600（每 LINE 帳號 10 不動）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = s => s.replace(/\r+\n/g, '\n')
const readMig = f => rd(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
const mig = readMig('20261223600000_ip_limits_x10.sql')
const down = rd(fs.readFileSync(new URL('../rollback/20261223600000_ip_limits_x10_down.sql', import.meta.url), 'utf8'))
const relay = readMig('20261020000200_relay_functions.sql')
const dev = readMig('20261216090000_device_code_ten_minutes.sql')
const quota = readMig('20261110100000_acct_quota_share.sql')
const liff = rd(fs.readFileSync(new URL('../functions/_shared/liff_login.ts', import.meta.url), 'utf8'))

const body = (sql, name) => {
  const m = new RegExp(`create or replace function public\\.${name}\\(`, 'i').exec(sql)
  assert.ok(m, name)
  return sql.slice(m.index, sql.indexOf('$function$;', m.index) + 11)
}
const swap = (t, a, b) => { assert.ok(t.includes(a), a); return t.replace(a, () => b) }
const SIGS = {
  asn_relay_register: 'text, text, text, text, text, text, text, text, text',
  asn_relay_redeem_reissue: 'text, text, text, text, text',
  asn_device_code_start: 'text, text, text, integer, text, text, text, text, text',
  asn_relay_quota_read: 'text, text',
}

test('靜態：四支函式只改限流數字；回復檔換回現行本體；只授權 service_role', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.ok(files.indexOf('20261223600000_ip_limits_x10.sql') > files.indexOf('20261223520000_card_wake_reset.sql'))
  const regOld = body(relay, 'irori_relay_register').replace('irori_relay_register', 'asn_relay_register')
  const reiOld = body(relay, 'irori_relay_redeem_reissue').replace('irori_relay_redeem_reissue', 'asn_relay_redeem_reissue')
  assert.equal(swap(body(mig, 'asn_relay_register'), 'if v_n >= 100 then', 'if v_n >= 10 then'), regOld)
  assert.equal(swap(body(mig, 'asn_relay_redeem_reissue'), 'if v_n >= 100 then', 'if v_n >= 10 then'), reiOld)
  assert.equal(swap(body(mig, 'asn_device_code_start'), "interval '1 hour') >= 100 then", "interval '1 hour') >= 10 then"), body(dev, 'asn_device_code_start'))
  assert.equal(swap(body(mig, 'asn_relay_quota_read'), 'if v_hits > 6000 or v_misses >= 300 then', 'if v_hits > 600 or v_misses >= 30 then'), body(quota, 'asn_relay_quota_read'))
  assert.equal(body(down, 'asn_relay_register'), regOld)
  assert.equal(body(down, 'asn_relay_redeem_reissue'), reiOld)
  assert.equal(body(down, 'asn_device_code_start'), body(dev, 'asn_device_code_start'))
  assert.equal(body(down, 'asn_relay_quota_read'), body(quota, 'asn_relay_quota_read'))
  for (const sql of [mig, down]) {
    for (const [name, args] of Object.entries(SIGS)) {
      assert.ok(sql.includes(`revoke all on function public.${name}(${args}) from public, anon, authenticated;`), name)
      assert.ok(sql.includes(`grant execute on function public.${name}(${args}) to service_role;`), name)
    }
    assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)/)
  }
})

test('靜態：LINE 登入每 IP 上限 600，每 LINE 帳號上限不動', () => {
  assert.ok(liff.includes('export const LIFF_IP_MAX_PER_HOUR = 600;'))
  assert.ok(liff.includes('export const LIFF_LINE_MAX_PER_HOUR = 10;'))
})
