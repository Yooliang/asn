// #2725 ②：換帳號後自動選繼續。畫面開關的行為（讀不到不假裝知道、存不成不停在看起來存好的樣子），
// 以及只在電腦版（gui）編譯、Rust 測試碰不到的監看接線（讀原始碼守）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { srcModule } from '../helpers/rs-module.mjs'
import { otherAccountAutoState } from '../../ui/lib/settings/other-account-auto.mjs'

const ref = value => ({ value })
const text = e => e.message
const fake = ({ get = true, set = on => on } = {}) => {
  const calls = []
  const answer = async v => { if (v instanceof Error) throw v; return v }
  return { calls, getOtherAccountAuto: () => answer(get), setOtherAccountAuto: on => { calls.push(on); return answer(set(on)) } }
}
/** 假勾選框：按下去瀏覽器會先把 checked 翻過去 */
const clicked = state => ({ checked: !(state.on.value === true) })

test('#2725 讀不到：值是未知、寫原因，按了不送', async () => {
  const api = fake({ get: new Error('這項設定暫時讀不到，請稍後再試') })
  const s = otherAccountAutoState(ref, api, text)
  await s.load()
  assert.equal(s.on.value, null)
  assert.equal(s.msg.value, '這項設定暫時讀不到，請稍後再試')
  const el = clicked(s)
  await s.toggle(el)
  assert.deepEqual(api.calls, [])
  assert.equal(el.checked, false)
})

test('#2725 存成了才改；存不成勾選框回到原狀並寫原因', async () => {
  const ok = otherAccountAutoState(ref, fake(), text)
  await ok.load()
  await ok.toggle(clicked(ok))
  assert.equal(ok.on.value, false)

  const bad = otherAccountAutoState(ref, fake({ set: () => new Error('這項設定沒有存成，請稍後再試') }), text)
  await bad.load()
  const el = clicked(bad)
  await bad.toggle(el)
  assert.equal(bad.on.value, true)
  assert.equal(el.checked, true, '畫面停在原本的值')
  assert.equal(bad.msg.value, '這項設定沒有存成，請稍後再試')
  assert.equal(bad.busy.value, false)
})

const watch = srcModule('launch/term/watch.rs')
// 提示關著時：每隔固定時間請收發室問一次帳號設定（不是每一輪都問），區塊收完才輪到「要不要讀」
const REFRESH = /if !prompts \{(?:(?!if !auto::should_read)[^])*?if now >= refresh_at \{\s*auto::request_refresh\(\);\s*refresh_at = now \+ auto::REFRESH_EVERY_MS;\s*\}\s*\}\s*if !auto::should_read/
// 提示關著時：按完自動選就記排程、跳下一扇，不往下做卡住通知
const SKIP = /if !prompts \{\s*if let Some\(line\) = schedule\.done\(&id, pace, view\.is_ok\(\), now\) \{\s*note\(now, &line\);\s*\}\s*continue;\s*\}/
const wiring = src => {
  const press = src.indexOf('account_menu.observe(&id, text, now)')
  const skip = SKIP.exec(src)?.index ?? -1
  return {
    // 「夥伴卡住時跳提示」關掉不能單獨讓讀畫面停下來
    either: src.includes('let prompts = !super::screen_watch::user_off();') && src.includes('if !auto::should_read(prompts, auto::wanted()) {\n                continue;'),
    refresh: REFRESH.test(src),
    answers: src.includes('account_menu.answered(&ask, answer, now);'),
    asks: src.includes('auto::Act::Ask(ask) => auto::push_ask(ask),'),
    // 只有判斷回「按」的那一條路會按
    onlyOnPress: (src.match(/other_account_continue\(/g) ?? []).length === 1 && /auto::Act::Press => \{\s*let pressed = [^;]*terms\.other_account_continue\(&id\)\);/.test(src),
    notified: src.includes('auto::push_notice(auto::Notice { label: name.clone(), partner_id, continued: pressed.is_ok() });'),
    // 提示關著時只做自動選，不做卡住通知與名單固定字
    stopsThere: press >= 0 && skip > press && src.indexOf('stuck.tick_session(') > skip && src.indexOf('write_screen_code(&screen_dir') > skip,
  }
}
const all = { either: true, refresh: true, answers: true, asks: true, onlyOnPress: true, notified: true, stopsThere: true }

test('#2725 監看接線：任一個需要就讀、問到才按、按完通知', () => {
  assert.deepEqual(wiring(watch.replace(/\r\n/g, '\n')), all)
})

test('#2725 提示關著時問帳號設定的間隔是 10 分鐘', () => {
  assert.match(srcModule('launch/auto_continue.rs'), /const REFRESH_EVERY_MS: u64 = 600_000;/)
})

test('#2725 接線守門抓得到：每一輪都問帳號設定、提示關著卻沒跳過', () => {
  const src = watch.replace(/\r\n/g, '\n')
  const broken = (from, to) => {
    assert.ok(src.includes(from), `原始碼裡要有：${from}`)
    return wiring(src.replace(from, to))
  }
  assert.equal(broken('if now >= refresh_at {', 'if true {').refresh, false)
  assert.equal(broken('refresh_at = now + auto::REFRESH_EVERY_MS;', '').refresh, false)
  assert.equal(broken('note(now, &line);\n                    }\n                    continue;\n                }', 'note(now, &line);\n                    }\n                }').stopsThere, false)
})

test('#2725 接線守門抓得到：照舊只看卡住提示的開關、提示關著卻照樣通知', () => {
  const src = watch.replace(/\r\n/g, '\n')
  const broken = (from, to) => {
    assert.ok(src.includes(from), `原始碼裡要有：${from}`)
    return wiring(src.replace(from, to))
  }
  assert.equal(broken('if !auto::should_read(prompts, auto::wanted()) {', 'if !prompts {').either, false)
  assert.equal(broken('if !prompts {\n                    if let Some(line) = schedule.done(', 'if false {\n                    if let Some(line) = schedule.done(').stopsThere, false)
  assert.equal(broken('auto::Act::Nothing => {}', 'auto::Act::Nothing => { let _ = terms.other_account_continue(&id); }').onlyOnPress, false)
})
