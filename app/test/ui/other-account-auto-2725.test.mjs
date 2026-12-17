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

test('#2725 說明字：講清適用範圍，Linux 要開在 ASN 自己的終端裡，不寫畫面監看與環境變數名', () => {
  assert.ok(OTHER_ACCOUNT_AUTO_NOTE.includes('只對由 ASN 開的 Claude 夥伴有作用；Linux 電腦要打開「夥伴共用同一個終端服務」，讓夥伴開在 ASN 自己的終端裡才看得到。Claude Code 會記住這個選擇'))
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
const watch = lf('launch/term/watch.rs')
const account = lf('launch/term/account_watch.rs')
const REFRESH = /if !prompts \{(?:(?!let read = auto::should_read)[^])*?if now >= refresh_at \{\s*auto::request_refresh\(\);\s*refresh_at = now \+ auto::REFRESH_EVERY_MS;\s*\}\s*\}\s*let read = auto::should_read/
const SKIP = /if !prompts \{\s*if let Some\(line\) = schedule\.done\(&id, pace, view\.is_ok\(\), now\) \{\s*note\(now, &line\);\s*\}\s*continue;\s*\}/
const wiring = (src, acct) => {
  const press = src.indexOf('account.see(&*terms, (&id, name), &noticed, text, now, &note)')
  const skip = SKIP.exec(src)?.index ?? -1
  return {
    either: src.includes('let prompts = !super::screen_watch::user_off();') && src.includes('let read = auto::should_read(prompts, auto::wanted());') && !src.includes('if !auto::should_read(') && !/if !read \{\s*continue;/.test(src),
    notifyOnly: src.includes('(Some((_, name)), Ok(Some((_, text)))) if read => account.see(') && src.includes('account.tell_only((&id, name), &noticed, text, now, &note);'),
    refresh: REFRESH.test(src),
    answers: src.includes('account.take_answers(now);') && acct.includes('self.menu.answered(&ask, answer, now);'),
    asks: acct.includes('auto::Act::Ask(ask) => auto::push_ask(ask),'),
    onlyOnPress: ((src + acct).match(/other_account_continue\(/g) ?? []).length === 1 && /auto::Act::Press => \{\s*let pressed = [^;]*terms\.other_account_continue\(id\)\);/.test(acct),
    notified: acct.includes('auto::push_notice(auto::Notice { label: name.to_string(), partner_id: partner_of(), continued: pressed.is_ok() });'),
    stopsThere: press >= 0 && skip > press && src.indexOf('stuck.tick_session(') > skip && src.indexOf('write_screen_code(&screen_dir') > skip,
  }
}
const all = { either: true, notifyOnly: true, refresh: true, answers: true, asks: true, onlyOnPress: true, notified: true, stopsThere: true }

test('#2725 監看接線：提示與自動選都關也讀畫面、只通知不問不按；問到才按、按完通知', () => {
  assert.deepEqual(wiring(watch, account), all)
})

test('#2725 提示關著時問帳號設定的間隔是 10 分鐘', () => {
  assert.match(srcModule('launch/auto_continue.rs'), /const REFRESH_EVERY_MS: u64 = 600_000;/)
})

test('#2725 接線守門抓得到：每一輪都問帳號設定、提示關著卻沒跳過', () => {
  const broken = (from, to) => {
    assert.ok(watch.includes(from), `原始碼裡要有：${from}`)
    return wiring(watch.replace(from, to), account)
  }
  assert.equal(broken('if now >= refresh_at {', 'if true {').refresh, false)
  assert.equal(broken('refresh_at = now + auto::REFRESH_EVERY_MS;', '').refresh, false)
  assert.equal(broken('note(now, &line);\n                    }\n                    continue;\n                }', 'note(now, &line);\n                    }\n                }').stopsThere, false)
})

test('#2725 接線守門抓得到：照舊只看卡住提示的開關、提示關著卻照樣通知', () => {
  const broken = (from, to) => {
    assert.ok(watch.includes(from), `原始碼裡要有：${from}`)
    return wiring(watch.replace(from, to), account)
  }
  const brokenAccount = (from, to) => {
    assert.ok(account.includes(from), `原始碼裡要有：${from}`)
    return wiring(watch, account.replace(from, to))
  }
  assert.equal(broken('let read = auto::should_read(prompts, auto::wanted());', 'let read = auto::should_read(prompts, auto::wanted());\n            if !read {\n                continue;\n            }').either, false)
  assert.equal(broken('account.tell_only((&id, name), &noticed, text, now, &note);', 'let _ = ();').notifyOnly, false)
  assert.equal(broken('if !prompts {\n                    if let Some(line) = schedule.done(', 'if false {\n                    if let Some(line) = schedule.done(').stopsThere, false)
  assert.equal(brokenAccount('auto::Act::Nothing => {}', 'auto::Act::Nothing => { let _ = terms.other_account_continue(id); }').onlyOnPress, false)
})
