import test from 'node:test'
import assert from 'node:assert/strict'
import { srcModule } from '../helpers/rs-module.mjs'
import { OTHER_ACCOUNT_AUTO_NOTE, otherAccountAutoState } from '../../ui/lib/settings/other-account-auto.mjs'

const ref = value => ({ value })
const text = e => e.message
const fake = ({ get = true, set = on => on } = {}) => {
  const calls = []
  const answer = async v => { if (v instanceof Error) throw v; return v }
  return { calls, getOtherAccountAuto: () => answer(get), setOtherAccountAuto: on => { calls.push(on); return answer(set(on)) } }
}
const clicked = state => !(state.on.value === true)

test('#2725 說明字：講清適用範圍，不寫畫面監看與環境變數名', () => {
  assert.ok(OTHER_ACCOUNT_AUTO_NOTE.includes('只對由 ASN 開的 Claude 夥伴有作用。Claude Code 會記住這個選擇'))
  assert.ok(!OTHER_ACCOUNT_AUTO_NOTE.includes('共用同一個終端服務'))
  assert.ok(!OTHER_ACCOUNT_AUTO_NOTE.includes('WezTerm'))
  assert.ok(!OTHER_ACCOUNT_AUTO_NOTE.includes('Windows'))
  assert.ok(!OTHER_ACCOUNT_AUTO_NOTE.includes('畫面監看'))
  assert.ok(!OTHER_ACCOUNT_AUTO_NOTE.includes('ASN_SCREEN_WATCH'))
  assert.ok(!OTHER_ACCOUNT_AUTO_NOTE.includes('目前只對 Windows'))
})

test('#2725 讀不到：值是未知、寫原因，按了不送', async () => {
  const api = fake({ get: new Error('這項設定暫時讀不到，請稍後再試') })
  const s = otherAccountAutoState(ref, api, text)
  await s.load()
  assert.equal(s.on.value, null)
  assert.equal(s.msg.value, '這項設定暫時讀不到，請稍後再試')
  await s.toggle(clicked(s))
  assert.deepEqual(api.calls, [])
  assert.equal(s.on.value, null)
})

test('#2725 存成了才改；存不成停在原值並寫原因', async () => {
  const ok = otherAccountAutoState(ref, fake(), text)
  await ok.load()
  await ok.toggle(clicked(ok))
  assert.equal(ok.on.value, false)

  const bad = otherAccountAutoState(ref, fake({ set: () => new Error('這項設定沒有存成，請稍後再試') }), text)
  await bad.load()
  await bad.toggle(clicked(bad))
  assert.equal(bad.on.value, true, '畫面停在原本的值')
  assert.equal(bad.msg.value, '這項設定沒有存成，請稍後再試')
  assert.equal(bad.busy.value, false)
})

const lf = rel => srcModule(rel).replace(/\r\n/g, '\n')
const start = lf('launch/term/watch.rs')
const loop = lf('launch/term/screen_loop.rs')
const account = lf('launch/term/account_watch.rs')
const wiring = (src, acct) => ({
  notifyOnly: /if !read \{\s*self\.account\.tell_only\([^;]*;\s*return false;\s*\}\s*let pressed = self\.account\.see\(/.test(src),
  refresh: src.includes('if (self.unattended || !prompts) && now >= self.refresh_at {\n            auto::request_refresh();\n            self.refresh_at = now + auto::REFRESH_EVERY_MS;\n        }'),
  answers: src.includes('self.account.take_answers(now);') && acct.includes('self.menu.answered(&ask, answer, now);'),
  asks: acct.includes('auto::Act::Ask(ask) => auto::push_ask(ask),'),
  onlyOnPress: ((src + acct).match(/other_account_continue\(/g) ?? []).length === 1 && /auto::Act::Press => \{\s*let pressed = [^;]*terms\.other_account_continue\(id\)\);/.test(acct),
  notified: acct.includes('auto::push_notice(auto::Notice { label: name.to_string(), partner_id: partner_of(), continued: pressed.is_ok() });'),
  stopsThere: /=> self\.see_account\([^\n]*\n[^}]*\};\s*if prompts \{\s*self\.see_prompt\(/.test(src) && (src.match(/self\.see_prompt\(/g) ?? []).length === 1,
})
const all = { notifyOnly: true, refresh: true, answers: true, asks: true, onlyOnPress: true, notified: true, stopsThere: true }

test('#2725 監看接線：提示與自動選都關也讀畫面、只通知不問不按；問到才按、按完通知', () => {
  assert.deepEqual(wiring(loop, account), all)
  assert.ok(start.includes('let read = auto::should_read(!user_off(), auto::wanted());\n            watch.tick('), '兩個開關都關也照樣跑那一輪')
})

test('#2725 提示關著時問帳號設定的間隔是 10 分鐘', () => {
  assert.match(srcModule('launch/auto_continue.rs'), /const REFRESH_EVERY_MS: u64 = 600_000;/)
})

test('#2725 接線守門抓得到：每一輪都問帳號設定、提示關著卻照樣記提示、都關著卻去按', () => {
  const swap = (text, from, to) => {
    assert.ok(text.includes(from), `原始碼裡要有：${from}`)
    return text.replace(from, to)
  }
  assert.equal(wiring(swap(loop, 'now >= self.refresh_at', 'true'), account).refresh, false)
  assert.equal(wiring(swap(loop, 'self.refresh_at = now + auto::REFRESH_EVERY_MS;', ''), account).refresh, false)
  assert.equal(wiring(swap(loop, 'if prompts {\n                self.see_prompt(', 'if true {\n                self.see_prompt('), account).stopsThere, false)
  assert.equal(wiring(swap(loop, 'if !read {', 'if false {'), account).notifyOnly, false)
  assert.equal(wiring(loop, swap(account, 'auto::Act::Nothing => {}', 'auto::Act::Nothing => { let _ = terms.other_account_continue(id); }')).onlyOnPress, false)
})
