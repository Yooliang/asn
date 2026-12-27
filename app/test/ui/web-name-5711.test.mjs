import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { ONBOARD_STORE, onboardSteps, planOnboarding, TEXT } from '../../ui/lib/onboard/onboard.mjs'
import { AsnWebNameGate } from '../../ui/parts/web-name-gate.mjs'
import { mountWebName, webNameApi } from '../../ui/pages/list/web-name-mount.mjs'
import { WEB_BACKEND_COMMANDS, WEB_NAME_TEXT, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const memFlag = init => { let v = init; return { load: async () => v, save: async d => { v = d }, patch: async f => { v = { ...(v ?? {}), ...f }; return v }, get: () => v } }
const signed = async () => ({ signed_in: true })

test('#5711 網頁版第一次取名：沒名字只問帳號名稱這一步，不出設備名稱；有名字就不問、順手記完成', async () => {
  assert.deepEqual(onboardSteps({ done: false, accountName: '朋友', deviceCustom: false, device: false }), ['account'])
  assert.deepEqual(onboardSteps({ done: false, accountName: '擁有者', deviceCustom: false, device: false }), [])
  assert.deepEqual(onboardSteps({ done: false, accountName: '朋友', deviceCustom: false }), ['account', 'device'], '電腦與手機照舊兩步')
  const f1 = memFlag(null)
  const p1 = await planOnboarding({ store: f1, status: signed, accountInfo: async () => ({ owner_name: '朋友' }), startup: {}, device: false })
  assert.deepEqual(p1.steps, ['account'])
  assert.equal(f1.get(), null)
  const f2 = memFlag(null)
  assert.deepEqual((await planOnboarding({ store: f2, status: signed, accountInfo: async () => ({ owner_name: '小明' }), startup: {}, device: false })).steps, [])
  assert.equal(f2.get().done, true)
  const f3 = memFlag({ done: true })
  let asked = 0
  assert.deepEqual((await planOnboarding({ store: f3, status: signed, accountInfo: async () => { asked++ }, startup: {}, device: false })).steps, [])
  assert.equal(asked, 0, '問過一次（旗標已設）就不再問')
})

test('#5711 取名畫面：填名字按完成就存、只有一步；旁邊有「先跳過」可按', async () => {
  const names = []
  const m = mountComponent(AsnWebNameGate, { api: { setAccountName: async n => { names.push(n); return n } } })
  try {
    assert.equal(m.findAll('input').length, 1, '只有帳號名稱一個欄位')
    assert.ok(m.findByText(TEXT.skip))
    assert.ok(m.findByText(TEXT.done), '只有一步，按鈕寫「完成」')
    await m.trigger(m.find('input'), 'input', { value: '  小明 ' })
    await m.trigger(m.find('form'), 'submit')
    await waitFor(() => m.emitted('done').length === 1, { what: '存好後送出 done' })
    assert.deepEqual(names, ['小明'])
    assert.equal(m.emitted('skip').length, 0)
  } finally { m.unmount() }
  const s = mountComponent(AsnWebNameGate, { api: { setAccountName: async () => { throw new Error('不該被叫到') } } })
  try {
    await s.trigger(s.findByText(TEXT.skip), 'click')
    assert.equal(s.emitted('skip').length, 1)
    assert.equal(s.emitted('done').length, 0)
  } finally { s.unmount() }
})

test('#5711 取名失敗：畫面顯示網頁殼翻好的白話、同一句進 log，人還能再試或跳過', async () => {
  const logs = []
  const keep = console.info
  console.info = (...a) => logs.push(a.join(' '))
  const api = webNameApi({ setAccountName: async () => { throw new Error('後台暫時連不上，請稍後再試') } })
  const m = mountComponent(AsnWebNameGate, { api })
  try {
    await m.trigger(m.find('input'), 'input', { value: '小明' })
    await m.trigger(m.find('form'), 'submit')
    await waitFor(() => m.find('[role="alert"]'), { what: '失敗說明' })
    const shown = m.find('[role="alert"]').textContent
    assert.ok(shown.includes('後台暫時連不上，請稍後再試'))
    assert.ok(logs.some(l => l.includes('後台暫時連不上，請稍後再試')), '進 log')
    assert.equal(m.emitted('done').length, 0)
    assert.ok(m.findByText(TEXT.skip))
  } finally { console.info = keep; m.unmount() }
})

test('#5711 網頁指令表：讀名字、改名字走後台 account_name，不再回不支援；讀的時候不替人填預設名字', () => {
  assert.ok(!WEB_UNSUPPORTED_COMMANDS.includes('auth_account_info') && !WEB_UNSUPPORTED_COMMANDS.includes('auth_account_name_set'))
  const info = WEB_BACKEND_COMMANDS.auth_account_info
  assert.equal(info.action, 'account_name')
  assert.deepEqual(info.body(), { fill_default: false })
  assert.deepEqual(info.reshape({ name: '朋友' }), { owner_name: '朋友' })
  assert.deepEqual(info.reshape(null), { owner_name: '' })
  const set = WEB_BACKEND_COMMANDS.auth_account_name_set
  assert.equal(set.action, 'account_name')
  assert.deepEqual(set.body({ name: '小明' }), { name: '小明' })
  assert.throws(() => set.body({ name: 5 }), /帳號名稱/)
  assert.equal(set.reshape({ name: '小明' }), '小明')
})

test('#5711 接線：網頁版啟動時只在網頁問帳號名稱（不帶設備名稱），問完或跳過都記完成；電腦與手機照舊走引導頁', () => {
  const src = read('ui/pages/list/startup-prefs.mjs')
  assert.match(src, /planOnboarding\(\{[^}]*device: !isWeb \}\)/)
  assert.match(src, /if \(plan\.steps\.length && isWeb\) \{\s+const signedIn = await mountWebName\(\{ auth: authApi, finish: \(\) => markOnboarded\(store\(ONBOARD_STORE\)\) \}\)/)
  assert.match(src, /location\.replace\('\.\.\/onboard\/onboard\.html'\)/)
  assert.equal(ONBOARD_STORE, 'onboard')
  assert.match(src, /if \(isWeb && plan\.unknown && \(await authApi\.status\(\)\.catch\(e => \{[^}]*\}\)\)\?\.signed_in !== true\) \{\s+await mountWebLogin\(\)/, '讀名字時被後台踢出登入：回到登入畫面，不是進清單')
})

test('#5711 取名畫面掛上時：填好與跳過都走同一個收尾（記完成旗標、拆掉畫面、把清單畫面還回來）', () => {
  const src = read('ui/pages/list/web-name-mount.mjs')
  assert.match(src, /const props = \{ api: webNameApi\(auth\), onDone: close, onSkip: close \}/)
  assert.match(src, /await finish\(\)/)
  assert.match(src, /host\.remove\(\)/)
  assert.match(src, /root\.style\.display = ''/)
})

test('#5711 後台失敗不把動作名與狀態碼露給人：400、404、500、回應格式不對都換成白話；登入失效、不准、太頻繁、連不上的白話照放行', () => {
  for (const cmd of ['auth_account_info', 'auth_account_name_set']) {
    const text = cmd === 'auth_account_info' ? WEB_NAME_TEXT.readFailed : WEB_NAME_TEXT.saveFailed
    const spec = WEB_BACKEND_COMMANDS[cmd]
    for (const raw of [
      Object.assign(new Error('account_name HTTP 400 bad_request'), { status: 400, backendCode: 'bad_request' }),
      Object.assign(new Error('account_name HTTP 404 not_found'), { status: 404, backendCode: 'not_found' }),
      Object.assign(new Error('account_name HTTP 500 internal'), { status: 500, backendCode: 'internal' }),
      new Error('account_name 的回應格式不對'),
    ]) {
      assert.throws(() => spec.onError(raw), e => e.message === text && e.cause === raw, raw.message)
    }
    for (const keep of [
      Object.assign(new Error('尚未登入，請先登入'), { code: 'auth:signed_out' }),
      Object.assign(new Error('網頁版不能做這件事'), { code: 'web:forbidden' }),
      Object.assign(new Error('操作太頻繁，請稍後再試'), { status: 429, backendCode: 'rate_limited' }),
      new Error('連線失敗：目前離線'),
    ]) assert.equal(spec.onError(keep), null, keep.message)
  }
  assert.ok(!/HTTP|\d{3}|_/.test(WEB_NAME_TEXT.readFailed + WEB_NAME_TEXT.saveFailed))
})

test('#5711 取名畫面收尾：登入已失效就不記完成旗標、回報沒登入；連點只收尾一次', () => {
  const src = read('ui/pages/list/web-name-mount.mjs')
  assert.match(src, /if \(closed\) return\s+closed = true/)
  assert.match(src, /const signedIn = status\?\.signed_in === true\s+if \(signedIn\) \{\s+try \{ await finish\(\) \}/)
  assert.match(src, /resolve\(signedIn\)/)
  const start = read('ui/pages/list/startup-prefs.mjs')
  assert.match(start, /const signedIn = await mountWebName\([^\n]*\)\s+if \(!signedIn\) \{\s+await mountWebLogin\(\)\s+await new Promise\(\(\) => \{\}\)/)
})

test('#5711 取名畫面真的掛上再收尾：登入還在就記完成旗標；登入已失效就不記、回報沒登入；連點跳過只收尾一次', async () => {
  const dummy = mountComponent({ template: '<div id="app"></div>' }, {})
  try {
    dummy.document.getElementById('app').setAttribute('v-cloak', '')
    for (const [signed, marked] of [[true, 1], [false, 0]]) {
      let finished = 0
      const auth = { status: async () => ({ signed_in: signed }), setAccountName: async n => n }
      const pending = mountWebName({ auth, finish: async () => { finished++ }, vue: dummy.Vue })
      const root = dummy.document.getElementById('app')
      assert.equal(root.hasAttribute('v-cloak'), false, '#7565 取名時不算還在載入，15 秒後不能蓋上載不完的說明')
      const skip = [...dummy.document.querySelectorAll('#web-name button')].find(b => b.textContent.includes(TEXT.skip))
      assert.ok(skip, '畫面上有先跳過')
      skip.click(); skip.click()
      assert.equal(await pending, signed)
      assert.equal(finished, marked)
      assert.ok(!dummy.document.getElementById('web-name'), '畫面拆掉')
      assert.equal(root.hasAttribute('v-cloak'), true, '#7565 取完名字，主畫面還沒出來前算載入中')
    }
  } finally { dummy.unmount() }
})
