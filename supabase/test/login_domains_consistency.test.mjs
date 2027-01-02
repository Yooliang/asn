// 官方登入網址主機白名單：各處同一份清單（#933 PR-5b，asn真 定案第 4 點）。
// 唯一來源：supabase/functions/_shared/login_domains.json（suffix＝本身或子網域、exact＝只收本身）。
// 對照：資料表約束、帶網址的 SQL 函式（同一個 migration 裡）、Edge 的 LINK_RE、Rust 的 secret_remote/link.rs（include_str! 讀 JSON）、手機畫面的 secret-ask.mjs、
// 電腦本機 Claude 登入的 claude_login.rs（ALLOWED_HOSTS＝suffix）；device_login.rs 的 Codex／Grok 主機要在 exact 裡。
// 有一處漏改就紅；正反例（login_link_cases.json）由各處自己的測試跑。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const D = JSON.parse(rd('supabase/functions/_shared/login_domains.json'))
const esc = d => d.replace(/\./g, '\\.')
const SQL_RULE = `^https://(([a-z0-9-]+\\.)*(${D.suffix.map(esc).join('|')})|${D.exact.map(esc).join('|')})(:443)?([/?#][\\x21-\\x5b\\x5d-\\x7e]*)?$`
// 最新一支定義登入網址規則的 migration（之後新增網域就是再加一支，這裡自動找最新的）
const latestRuleMigration = () => {
  const dir = new URL('../migrations/', import.meta.url)
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  return files.filter(f => /secret_requests_link_ck/.test(fs.readFileSync(new URL(f, dir), 'utf8'))).pop()
}

test('清單本身：兩組都非空、沒有重複、都是小寫主機', () => {
  assert.ok(D.suffix.length >= 3 && D.exact.length >= 2)
  const all = [...D.suffix, ...D.exact]
  assert.equal(new Set(all).size, all.length)
  for (const h of all) assert.match(h, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, h)
})

test('SQL：最新一支規則 migration 的約束與函式，都等於清單產生的規則', () => {
  const f = latestRuleMigration()
  assert.equal(f, '20261112400000_setup_device_login.sql')
  assert.equal(rd(`supabase/migrations/${f}`).split(SQL_RULE).length - 1, 2)
})

test('Edge：LINK_RE 等於清單產生的規則', () => {
  const ts = rd('supabase/functions/_shared/secret_remote.ts')
  const m = ts.match(/export const LINK_RE = \/(.*)\/;/)
  assert.ok(m, '找不到 LINK_RE')
  assert.equal(m[1].replace(/\\\//g, '/'), SQL_RULE)
})

test('Rust：link.rs 編譯時讀這份 JSON，不另外寫主機清單', () => {
  const rs = rd('app/src-tauri/src/secret_remote/link.rs')
  assert.match(rs, /include_str!\("\.\.\/\.\.\/\.\.\/\.\.\/supabase\/functions\/_shared\/login_domains\.json"\)/)
  const code = rs.slice(0, rs.indexOf('#[cfg(test)]'))
  for (const h of [...D.suffix, ...D.exact]) assert.ok(!code.includes(`"${h}"`), `link.rs 的程式碼不該自己寫 ${h}`)
})

test('裝置碼型登入的 Codex／Grok 主機（codex_device_login.rs／device_login.rs、手機共用的 device_relay.rs）都在 JSON 的 exact 裡（電腦讀得到的網址，手機也一定認得）', () => {
  for (const [file, name] of [['vendors/codex/codex_device_login.rs', 'CODEX_HOSTS'], ['agent_setup/device_login.rs', 'GROK_HOSTS'], ['device/device_relay.rs', 'CODEX_LOGIN_HOSTS'], ['device/device_relay.rs', 'GROK_LOGIN_HOSTS']]) {
    const rs = rd(`app/src-tauri/src/${file}`)
    const m = rs.match(new RegExp(`pub const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\];`))
    assert.ok(m, `找不到 ${name}`)
    const hosts = [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1])
    assert.ok(hosts.length >= 1, name)
    for (const h of hosts) assert.ok(D.exact.includes(h), `${name} 的 ${h} 不在 login_domains.json 的 exact 裡`)
  }
})

test('電腦本機的 Claude 登入（claude_login.rs）收的主機等於 JSON 的 suffix', () => {
  const rs = rd('app/src-tauri/src/vendors/claude/claude_login_flow.rs')
  const m = rs.match(/const ALLOWED_HOSTS: \[&str; \d+\] = \[([^\]]*)\];/)
  assert.ok(m, '找不到 ALLOWED_HOSTS')
  assert.deepEqual([...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]), D.suffix)
})

test('手機畫面：secret-ask.mjs 的兩份清單等於 JSON', async () => {
  const m = await import('../../app/ui/lib/notice/secret-ask.mjs')
  assert.deepEqual(m.LOGIN_HOSTS, D.suffix)
  assert.deepEqual(m.LOGIN_EXACT_HOSTS, D.exact)
})
