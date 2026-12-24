import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { SWITCH_CANCEL_TEXT, SWITCH_NOT_ALLOWED_DETAIL, SWITCH_RESULT_TEXT, cancelFailText, notTakenText, switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { backendErrorText, hasCjk, plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { deadInvite } from '../../ui/lib/liff/liff-app.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'

const code = (action, status, word) => new Error(`${action} HTTP ${status} ${word}`)
const heard = fn => {
  const lines = [], warn = console.warn
  console.warn = (...a) => lines.push(a.join(' '))
  try { return { said: fn(), lines } } finally { console.warn = warn }
}
afterEach(() => setLang('zh-Hant'))

test('#6577 有代碼就查字串表：兩種語言都對，參數代進去；查不到的代碼當沒有代碼', () => {
  const e = Object.assign(new Error('舊的句子'), { code: 'group:bad_member_named', params: { name: '小明' } })
  assert.equal(plainMessage(e), '「小明」不在你的名單裡，帶不進來。')
  assert.equal(plainMessage('[group:bad_member_named]{"name":"小明"} 舊的句子'), '「小明」不在你的名單裡，帶不進來。')
  assert.equal(plainMessage('[launch:no_such_code] 還沒登記的句子'), '還沒登記的句子')
  setLang('en')
  assert.equal(plainMessage(e), '“小明” isn’t in your list, so it can’t be added.')
  assert.equal(plainMessage('[group:bad_member_named]{"name":"小明"} 舊的句子'), '“小明” isn’t in your list, so it can’t be added.')
})

test('#6579 沒有代碼的中文錯誤：繁中照原文；英文說通用的一句，原文寫進記錄；英文原文照樣顯示', () => {
  assert.equal(plainMessage('那台設備回報：磁碟滿了'), '那台設備回報：磁碟滿了')
  setLang('en')
  const { said, lines } = heard(() => plainMessage('那台設備回報：磁碟滿了（英文模式）'))
  assert.equal(said, 'That didn’t work. Try again later.')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /那台設備回報：磁碟滿了（英文模式）/)
  assert.deepEqual(heard(() => plainMessage('那台設備回報：磁碟滿了（英文模式）')).lines, [], '同一句不重複記')
  assert.equal(plainMessage('disk full'), 'disk full')
  assert.equal(heard(() => plainMessage('改名沒有成功', 'Couldn’t rename.')).said, 'Couldn’t rename.')
  assert.equal(heard(() => plainMessage('改名又沒有成功', '改名失敗')).said, 'That didn’t work. Try again later.')
  assert.equal(plainMessage(undefined), 'That didn’t work. Try again later.')
})

test('#6626 後台的代碼照領域查，再查共用；沒有鍵的代碼繁中用後台的白話、英文用通用句並記下', () => {
  const both = (e, zh, en) => {
    setLang('zh-Hant'); assert.equal(backendErrorText('group', e), zh)
    setLang('en'); assert.equal(heard(() => backendErrorText('group', e)).said, en)
  }
  both({ error: 'view_only', detail: '後台自己的說法' }, '你在這個群組只能觀看，不能發言。', 'You can only view this group. You can’t post.')
  both(code('group_create', 400, 'bad_request'), '這個操作這次沒辦法送出，請把 ASN 更新到最新版再試。', 'This couldn’t be sent. Update ASN to the latest version and try again.')
  both({ error: 'brand_new', detail: '新的錯誤說明' }, '新的錯誤說明', 'That didn’t work in this group. Try again later.')
  both({ error: 'brand_new' }, '群組操作失敗，晚點再試。', 'That didn’t work in this group. Try again later.')
  both(code('group_create', 500, 'constructor'), '群組操作失敗，晚點再試。', 'That didn’t work in this group. Try again later.')
})

const backendCodes = file => {
  const table = fs.readFileSync(new URL(`../../../supabase/functions/_shared/${file}`, import.meta.url), 'utf8').match(/const ERROR_TEXT[^{]*\{([\s\S]*?)\n\};/)[1]
  return [...table.matchAll(/^\s+([a-z_]+):/gm)].map(m => m[1])
}
const UNSAID = { 'groups.ts': ['consent_required', 'line_invite_off', 'not_inviter'], 'account_switch.ts': ['done', 'taken'] }

test('#6628 #6692 後台會回的每個代碼，英文都有自己的句子，沒有中文漏出來', () => {
  setLang('en')
  for (const [file, say] of [['groups.ts', groupErrorText], ['account_switch.ts', acctErrorText], ['account_switch.ts', e => switchFailReason({ error: e })]]) {
    const general = say(code('x', 418, 'zzz'))
    const codes = backendCodes(file)
    assert.ok(codes.length > 10, file)
    assert.deepEqual(codes.filter(c => say(code('x', 418, c)) === general).sort(), UNSAID[file], file)
    for (const c of codes) assert.equal(hasCjk(say(code('x', 418, c))), false, `${file} ${c}`)
  }
  for (const s of ['HTTP 401', 'HTTP 403', 'HTTP 404', 'HTTP 410', 'HTTP 429', 'HTTP 502', '連線失敗：逾時', '尚未登入，無法建立群組', '電腦端自己寫的說明', '']) {
    for (const say of [groupErrorText, acctErrorText, e => switchFailReason({ error: e })]) assert.equal(hasCjk(heard(() => say(s)).said), false, `${s} → ${say(s)}`)
  }
})

test('#6628 群組：帶是哪一位的，兩種語言都說名字；同名的補設備', () => {
  const choices = [{ key: 'A~小明', label: '小明', device: '家用機' }, { key: 'B~小明', label: '小明', device: '筆電' }]
  const e = code('group_create', 400, 'bad_member:A~小明')
  assert.equal(groupErrorText(e, choices), '「小明」（家用機）不在你的名單裡，帶不進來。')
  assert.equal(groupErrorText(e, choices.slice(0, 1)), '「小明」不在你的名單裡，帶不進來。')
  setLang('en')
  assert.equal(groupErrorText(e, choices), '“小明” (家用機) isn’t in your list, so it can’t be added.')
})

test('#6628 LINE 入口：邀請失效的判斷不受語言影響', () => {
  const used = code('group_invite_accept', 410, 'invite_used'), busy = code('group_invite_accept', 429, 'rate_limited')
  for (const lang of ['zh-Hant', 'en', 'zh-Hant']) {
    setLang(lang)
    assert.equal(deadInvite(used), true, lang)
    assert.equal(deadInvite(busy), false, lang)
  }
})

test('#6692 切換帳號：每一種結果英文都沒有中文；那台回報的中文原因不直接顯示', () => {
  setLang('en')
  const fails = [{ code: 'timeout' }, { code: 'missing' }, { code: 'no_id' }, { status: 'denied' }, { status: 'denied', detail: SWITCH_NOT_ALLOWED_DETAIL }, { status: 'failed' }, { status: 'failed', detail: '帳號檔讀不到。' }, null]
  for (const f of fails) assert.equal(hasCjk(heard(() => SWITCH_RESULT_TEXT.fail(switchFailReason(f))).said), false, JSON.stringify(f))
  for (const c of ['taken', 'done', 'not_found', 'forbidden']) assert.equal(hasCjk(cancelFailText(code('acct_switch_cancel', 409, c))), false, c)
  for (const s of [...Object.values(SWITCH_CANCEL_TEXT).filter(v => typeof v === 'string'), SWITCH_RESULT_TEXT.ok('Laptop'), SWITCH_RESULT_TEXT.ok(''), SWITCH_RESULT_TEXT.waiting, notTakenText({ status: 'pending' }, 60_000)]) assert.equal(hasCjk(s), false, s)
  setLang('zh-Hant')
  assert.equal(switchFailReason({ status: 'failed', detail: '帳號檔讀不到。' }), '那台沒有完成切換：帳號檔讀不到。')
  assert.equal(SWITCH_CANCEL_TEXT.button, '取消切換')
})

test('#6626 err. 開頭的鍵：只有一層領域，名稱是小寫英文、數字、底線', () => {
  const keys = Object.keys(CATALOG).filter(k => k.startsWith('err.'))
  assert.ok(keys.length > 40)
  assert.deepEqual(keys.filter(k => !/^err\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(k)), [])
})
