import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { bindNext, canStart, showSkip } from '../../ui/lib/account/login.mjs'
import { otherAccountText } from '../../ui/lib/account/login-text.mjs'
import * as Vue from 'vue'
import { accountMark, chatsOfAccount, ownedByOther } from '../../ui/lib/account/account-switch.mjs'
import { mountWebOther } from '../../ui/pages/list/web-other-mount.mjs'
import { AsnOtherAccountChoice } from '../../ui/parts/other-account-choice.mjs'
import { LOCAL_KEYS, forgetAccountLocals } from '../../ui/lib/settings/local-prefs.mjs'

globalThis.Vue = Vue
const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('這台是另一個帳號的：停在選擇，不進名單，也不能暫時不登入', () => {
  assert.deepEqual(bindNext({ state: 'other_account', note: 'x' }), { action: 'choose' })
  assert.deepEqual([canStart('other'), showSkip(true, 'other')], [false, false])
  const lib = read('src-tauri/src/lib.rs')
  assert.match(lib, /needs_login: [^\n]+ \|\| account::switch::held\(&app\.data_dir, &auth\),/)
  assert.match(lib, /can_skip_login: app\.relay\.is_some\(\) && !account::switch::held\(&app\.data_dir, &auth\),/)
})

test('說明：先講會刪掉什麼、刪了回不來，手機和電腦各用自己的說法', () => {
  const pc = otherAccountText('computer'), phone = otherAccountText('phone')
  for (const t of [pc, phone]) assert.match(t.confirm, /訊息、照片、名字和設定會刪掉，刪了回不來/)
  assert.match(pc.confirm, /夥伴資料夾裡的檔案不會動/)
  assert.doesNotMatch(phone.confirm, /夥伴資料夾|這台電腦/)
  assert.match(phone.title, /^這支手機是別的帳號的$/)
  assert.doesNotMatch(otherAccountText('browser').confirm, /離線|夥伴資料夾/)
})

test('改成自己的之後，只留外觀和這次的登入，名單快取、通知、對話存檔都清掉', () => {
  const box = new Map(LOCAL_KEYS.map(k => [k, 'x']))
  forgetAccountLocals({ getItem: k => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: k => box.delete(k) })
  assert.deepEqual([...box.keys()].sort(), ['asnAvatarStyle', 'asnBrowserCredential', 'asnListPaneW', 'asnSkin', 'asnUsageBar', 'asnWebDevice'])
})

async function choice(back, take) {
  const calls = []
  const props = { device: 'computer', back: async () => { calls.push('back'); await back?.() }, take: async () => { calls.push('take'); await take?.() } }
  const s = AsnOtherAccountChoice.setup(props)
  return { s, calls }
}

test('刪除要按兩次：先看說明再確認；失敗留在原地講原因，可以再試', async () => {
  const { s, calls } = await choice(null, () => { throw new Error('連不上後台，請檢查網路') })
  assert.match(AsnOtherAccountChoice.template, /@click="asking = true">{{ t\.take }}/)
  assert.equal((AsnOtherAccountChoice.template.match(/goTake/g) ?? []).length, 1)
  assert.match(AsnOtherAccountChoice.template, /<asn-confirm v-if="asking" danger [^>]*@yes="goTake"/)
  s.asking.value = true
  await s.goTake()
  assert.deepEqual([calls, s.busy.value, s.asking.value, s.error.value], [['take'], false, false, '連不上後台，請檢查網路'])
  await s.goBack()
  assert.deepEqual([calls, s.busy.value, s.error.value], [['take', 'back'], true, ''], '成功後等重開，按鈕先不能再按')
  await s.goBack()
  assert.equal(calls.length, 2)
})

test('登入畫面：後台收下之後才清瀏覽器裡的；用回原帳號只登出，不清', () => {
  const js = read('ui/pages/login/login.js')
  assert.match(js, /if \(next\.action === 'choose'\) { phase\.value = 'other'; return }/)
  assert.match(read('ui/lib/account/login-panel.mjs'), /bind\({ reopen: true }\)/, '在設定裡登入，也回到登入畫面選')
  assert.match(js, /const take = async \(\) => { const out = await authApi\.takeOver\(\); forgetAccountLocals\(\); go\(out\) }/)
  assert.match(js, /const back = async \(\) => { clearRosterCache\(\); await authApi\.logout\(false\); location\.reload\(\) }/)
})

const box = start => { let v = start; return { load: async () => v, save: async x => { v = x }, now: () => v } }
const mark = email => accountMark(async () => ({ email }))

test('網頁版：對話存檔記著是哪個帳號的，換人登入先問，存檔不動', async () => {
  const [a, b] = [await mark('a@example.com'), await mark('b@example.com')]
  assert.equal(await mark(' A@Example.com'), a, '大小寫不同算同一個')
  const chats = box({ logs: { x: [1] } })
  assert.equal(await ownedByOther(chats, a), false)
  assert.deepEqual(chats.now(), { logs: { x: [1] }, account: a }, '舊存檔沒記帳號，這次記下，內容不動')
  await chatsOfAccount(chats, a).save({ logs: { x: [1, 2] } })
  assert.ok(!JSON.stringify(chats.now()).includes('example'), '只記雜湊')
  assert.equal(await ownedByOther(chats, b), true)
  assert.deepEqual(chats.now(), { logs: { x: [1, 2] }, account: a }, '還沒選，什麼都不清')
  assert.equal(await ownedByOther(chats, a), false)
})

test('網頁版：讀不到是哪個帳號、存檔打不開，照舊用，不擋也不清', async () => {
  const quiet = { warn: () => {} }
  assert.equal(await accountMark(async () => { throw new Error('x') }, quiet), '')
  const chats = box({ account: 'z' })
  assert.equal(await ownedByOther(chats, ''), false)
  assert.equal(chatsOfAccount(chats, ''), chats)
  assert.equal(await ownedByOther({ load: async () => { throw new Error('x') } }, 'a', quiet), false)
})

test('網頁版畫面：用回原帳號只清名單快取、登出；改成我的才清其他的；清單先藏起來', async () => {
  const calls = [], root = { style: {}, removeAttribute() {} }, saved = globalThis.document
  let shown
  globalThis.document = { createElement: () => ({}), body: { appendChild() {} }, getElementById: () => root }
  try {
    const vue = { createApp: o => ({ mount: () => { shown = o.render() } }), h: (c, props, kids) => ({ c, props, kids }) }
    mountWebOther({ vue, auth: { logout: async stop => { calls.push(['logout', stop]) } }, forget: () => calls.push('forget'), clearCache: () => calls.push('cache'), reload: () => calls.push('reload') })
    assert.equal(root.style.display, 'none')
    assert.equal(shown.props.heading, '這個瀏覽器是別的帳號的')
    const { c, props } = shown.kids()
    assert.equal(c, AsnOtherAccountChoice)
    assert.deepEqual(calls, [])
    await props.back()
    assert.deepEqual(calls.splice(0), ['cache', ['logout', false], 'reload'])
    await props.take()
    assert.deepEqual(calls, ['forget', 'reload'])
  } finally { globalThis.document = saved }
})

test('網頁版接線：先問完才讀個人設定、開始同步；電腦和手機由程式那一層擋', () => {
  const src = read('ui/pages/list/startup-prefs.mjs')
  assert.match(src, /const mark = isWeb && !info\.error && !info\.shot \? await accountMark\(authApi\.status\) : ''/)
  const ask = src.indexOf('if (await ownedByOther('), login = src.indexOf('if (info.needs_login)')
  assert.ok(login > 0 && login < ask && ask < src.indexOf('planOnboarding({') && ask < src.indexOf('await loadMovedMe('))
  assert.match(src, /if \(await ownedByOther\(store\('chats'\), mark\)\) {\s+mountWebOther\(\)\s+await new Promise\(\(\) => {}\)\s+}/, '停在這裡，不往下跑')
  assert.match(read('ui/pages/list/core-roster.mjs'), /transport, store: saveHealth\.watchStore\('chats', chatsStore\),/)
})

test('已經停在選擇畫面時，開機不再自己綁一次、不會一直重開', () => {
  const rs = read('src-tauri/src/accounts/account/account_switch.rs')
  assert.match(rs, /pub async fn bind_at_startup\([^{]*{\s*if held\(&app\.data_dir, auth\) {\s*return;\s*}\s*if bind_this\(/)
  assert.match(read('ui/pages/login/login.js'), /!info\.can_skip_login && [^\n]*signed_in \? vm\.finish\(\)/)
  assert.match(read('src-tauri/src/lib.rs'), /can_skip_login: [^\n]*&& !account::switch::held\(/)
})
