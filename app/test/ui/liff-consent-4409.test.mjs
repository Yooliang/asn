import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createLiffLogin, LIFF_CONSENT_REASON, LIFF_LOGIN_ACTION, LIFF_PREVIEW_ACTION, LIFF_SIGNUP_CONSENT_VERSION, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { LIFF_CONSENT_TEXT, LIFF_TITLE, PRIVACY_POLICY_URL, consentLead, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { startLiff } from '../../ui/lib/liff/liff-entry.mjs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { WEB_DEVICE_HEADER, WEB_USER_HEADER, createBackend } from '../../ui/lib/web/web-backend.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const CODE = 'Abcdefgh12345678_-xy'
const ID_TOKEN = 'aaaaaaaa.bbbbbbbb.cccccccc'
const quiet = () => {}
const tick = () => new Promise(r => setTimeout(r, 0))
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

const fakeSession = () => {
  let token = ''
  return { deviceId: () => 'D'.repeat(32), token: () => token, signedIn: () => token !== '', setToken: v => { token = v }, clearToken: () => { token = '' } }
}
const fakeSdk = () => ({ init: async () => {}, isLoggedIn: () => true, isInClient: () => true, login() {}, getIDToken: () => ID_TOKEN, getDecodedIDToken: () => ({ exp: Infinity }) })

function server({ hasAccount = false, shut = '', preview = { valid: true, inviter_name: '阿明', room_name: '案子' }, previewStatus = 200, rooms = [{ id: 'r1', name: '案子', members: [{ member: '~u:aaaa' }], mine: [{ member: '~u:aaaa', unread: 0 }] }] } = {}) {
  const seen = []
  let account = hasAccount
  const fetchFn = async (url, init) => {
    const action = new URL(url).searchParams.get('action')
    const body = init.body ? JSON.parse(init.body) : null
    seen.push({ action, body, auth: init.headers?.[WEB_USER_HEADER] ?? null })
    const reply = (status, b) => ({ ok: status < 300, status, json: async () => b, text: async () => JSON.stringify(b) })
    if (action === LIFF_LOGIN_ACTION) {
      if (!account && body.consent !== LIFF_SIGNUP_CONSENT_VERSION) return reply(409, { error: 'signup_consent_required' })
      account = true
      return reply(200, { access_token: 'tok' })
    }
    if (action === LIFF_PREVIEW_ACTION) return reply(previewStatus, previewStatus === 200 ? preview : { error: 'x' })
    if (!init.headers?.[WEB_USER_HEADER] || !account) return reply(401, { error: 'unauthorized' })
    if (action === 'group_invite_preview') return (shut ? reply(shut === 'room_closed' ? 410 : 409, { error: shut }) : reply(200, { kind: 'room', room_name: '案子', inviter_name: '阿明' }))
    if (action === 'group_invite_accept') return reply(200, { room_id: 'r1' })
    if (action === 'room_list') return reply(200, { rooms })
    if (action === 'room_read') return reply(200, { messages: [] })
    return reply(404, { error: 'not_found' })
  }
  return { seen, fetchFn, actions: () => seen.map(s => s.action), dropAccount: () => { account = false }, hasAccount: () => account }
}

function rig(opts = {}) {
  const srv = server(opts)
  const session = fakeSession()
  const login = createLiffLogin({ sdk: fakeSdk(), liffId: '1234567-abcdefgh', base: BASE, session, fetchFn: srv.fetchFn, log: quiet })
  const backend = createBackend({ base: BASE, session, fetchFn: srv.fetchFn, log: quiet })
  const host = createLiffHost({ backend, login })
  const paths = []
  const app = createLiffApp({ hostCall: host.invoke, nav: (p, o) => paths.push([p, o?.replace === true]), login, log: quiet })
  return { srv, session, login, app, paths }
}

const SHUT = [['room_closed', '這個群組已經結束了。', false], ['member_limit', '這個群組的人數已經滿了，請邀請你的人先空出位子，再試一次。', true]]

const render = async app => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  return renderToString(Vue.createSSRApp(LiffApp, { app }))
}

test('#4409 同意版本：前端送的版本和後台認的是同一個字串', () => {
  const ts = read('../../../supabase/functions/_shared/liff_login.ts')
  assert.equal(/export const SIGNUP_CONSENT_VERSION = "([^"]+)";/.exec(ts)?.[1], LIFF_SIGNUP_CONSENT_VERSION)
  assert.match(ts, /export const SIGNUP_CONSENT_REQUIRED = "signup_consent_required";/)
  assert.match(read('../../../supabase/functions/_shared/liff_invite_preview.ts'), new RegExp(`LIFF_PREVIEW_ACTION = "${LIFF_PREVIEW_ACTION}"`))
})

test('#4409 LINE 登入：還沒有帳號時開機不帶同意，後台說要同意就回 consent、不存憑證；之後按同意才帶版本再換一次', async () => {
  const r = rig()
  assert.deepEqual(await r.login.boot(), { ok: false, reason: LIFF_CONSENT_REASON })
  assert.equal(r.session.signedIn(), false)
  assert.equal(r.login.failure(), '', '要同意不是失敗')
  assert.deepEqual(r.srv.seen[0].body, { id_token: ID_TOKEN })
  assert.deepEqual(await r.login.signup(), { ok: true })
  assert.deepEqual(r.srv.seen[1].body, { id_token: ID_TOKEN, consent: LIFF_SIGNUP_CONSENT_VERSION })
  assert.equal(r.session.token(), 'tok')
})

test('#4409 LINE 登入：已經有帳號的人開機直接登入，不經同意', async () => {
  const r = rig({ hasAccount: true })
  assert.deepEqual(await r.login.boot(), { ok: true })
  assert.deepEqual(r.srv.actions(), [LIFF_LOGIN_ACTION])
  assert.deepEqual(r.srv.seen[0].body, { id_token: ID_TOKEN })
})

test('#4409 續登：帳號不在了，續登不帶同意、不重建帳號，回 consent 讓畫面顯示要先同意', async () => {
  const r = rig({ hasAccount: true })
  assert.deepEqual(await r.login.boot(), { ok: true })
  r.srv.dropAccount()
  assert.deepEqual(await r.login.renew(), { ok: false, reason: LIFF_CONSENT_REASON })
  const logins = r.srv.seen.filter(s => s.action === LIFF_LOGIN_ACTION)
  assert.equal(logins.length, 2)
  for (const s of logins) assert.deepEqual(s.body, { id_token: ID_TOKEN })
  assert.equal(r.srv.hasAccount(), false)
  assert.equal(r.session.signedIn(), false)
})

test('#4409 續登：清單讀到一半帳號不見了，自動續登也不帶同意、不重建，丟出要先同意的白話', async () => {
  const r = rig({ hasAccount: true })
  const host = createLiffHost({ backend: createBackend({ base: BASE, session: r.session, fetchFn: r.srv.fetchFn, log: quiet }), login: r.login })
  assert.deepEqual(await r.login.boot(), { ok: true })
  r.srv.dropAccount()
  await assert.rejects(host.invoke('relay_rooms', {}), e => e.message === LIFF_TEXT.consent)
  assert.ok(r.srv.seen.filter(s => s.action === LIFF_LOGIN_ACTION).every(s => !('consent' in s.body)))
  assert.equal(r.srv.hasAccount(), false)
})

test('#4409 不需登入看邀請：不帶登入憑證，回有效與否、邀請人、群組名；後台忙或連不上回對應原因；形狀不對算用不了', async () => {
  const r = rig()
  assert.deepEqual(await r.login.invitePreview(CODE), { ok: true, valid: true, inviter: '阿明', room: '案子' })
  assert.deepEqual(r.srv.seen[0], { action: LIFF_PREVIEW_ACTION, body: { code: CODE }, auth: null })
  assert.deepEqual(await rig({ preview: { valid: false } }).login.invitePreview(CODE), { ok: true, valid: false, inviter: '', room: '' })
  assert.deepEqual(await rig({ preview: { valid: true, inviter_name: '\u200b', room_name: '案\u202e子' } }).login.invitePreview(CODE), { ok: true, valid: true, inviter: '', room: '案子' })
  assert.deepEqual(await rig({ previewStatus: 429 }).login.invitePreview(CODE), { ok: false, reason: 'busy' })
  assert.deepEqual(await rig({ preview: { inviter_name: '阿明' } }).login.invitePreview(CODE), { ok: false, reason: 'unusable' })
  const off = createLiffLogin({ sdk: fakeSdk(), liffId: 'x', base: BASE, session: fakeSession(), fetchFn: async () => { throw new TypeError('net') }, log: quiet })
  assert.deepEqual(await off.invitePreview(CODE), { ok: false, reason: 'offline' })
  assert.equal(off.failure(), '', '看邀請失敗不算登入失敗')
})

test('#4409 入口：後台說要同意時進同意階段，不顯示無法使用', async () => {
  const shown = []
  const done = await startLiff({ login: { boot: async () => ({ ok: false, reason: LIFF_CONSENT_REASON }) }, view: { show: s => shown.push(s) } }).done
  assert.equal(done, 'consent')
  assert.deepEqual(shown.map(s => s.phase), ['loading', 'consent'])
})

test('#4409 邀請路由的同意頁：先用不需登入的預覽顯示誰邀請加入哪個群組；沒勾不建帳號；勾了才建帳號、再接受邀請、進對話頁', async () => {
  const r = rig()
  await r.login.boot()
  assert.equal(await r.app.openConsent(liffRoute(`/i/${CODE}`)), 'consent')
  assert.equal(r.app.state.consent.lead, '阿明 邀請你加入群組「案子」。')
  assert.equal(await r.app.signup(), 'consent', '沒勾同意，按了也不送')
  assert.deepEqual(r.srv.actions(), [LIFF_LOGIN_ACTION, LIFF_PREVIEW_ACTION])
  r.app.state.consent.agree = true
  await r.app.signup()
  for (let i = 0; i < 20 && r.app.state.chat !== 'ready'; i++) await tick()
  assert.deepEqual(r.srv.actions(), [LIFF_LOGIN_ACTION, LIFF_PREVIEW_ACTION, LIFF_LOGIN_ACTION, 'group_invite_preview', 'group_invite_accept', 'room_list', 'room_read'])
  assert.equal(r.srv.seen[2].body.consent, LIFF_SIGNUP_CONSENT_VERSION)
  assert.deepEqual(r.paths, [['/c/r1', true]])
  assert.equal(r.app.state.page, 'room')
  assert.equal(r.app.state.room, 'r1')
})

test('#4409 清單路由的同意頁（第一次來、沒有邀請）：顯示建立帳號，勾了建好帳號後開清單', async () => {
  const r = rig()
  await r.login.boot()
  assert.equal(await r.app.openConsent(liffRoute('/')), 'consent')
  assert.equal(r.app.state.consent.lead, '')
  r.app.state.consent.agree = true
  assert.equal(await r.app.signup(), 'list')
  assert.deepEqual(r.srv.actions(), [LIFF_LOGIN_ACTION, LIFF_LOGIN_ACTION, 'room_list'])
})

test('#4409 同意頁：邀請失效直接無法使用、不給建帳號；預覽連不上用連不上的白話；認不得的網址無法使用', async () => {
  const dead = rig({ preview: { valid: false } })
  assert.equal(await dead.app.openConsent(liffRoute(`/i/${CODE}`)), 'unusable')
  assert.equal(dead.app.state.text, LIFF_TEXT.unusable)
  const busy = rig({ previewStatus: 503 })
  await busy.app.openConsent(liffRoute(`/i/${CODE}`))
  assert.equal(busy.app.state.text, LIFF_TEXT.busy)
  const odd = rig()
  assert.equal(await odd.app.openConsent(liffRoute('/photo')), 'unusable')
  assert.deepEqual(odd.srv.actions(), [])
})

test('#4409 同意頁：建帳號失敗就無法使用、不往下接受邀請；同意頁上按上一頁不會去讀要登入的清單', async () => {
  const r = rig()
  await r.app.openConsent(liffRoute('/'))
  assert.equal(await r.app.open(liffRoute(`/i/${CODE}`)), 'consent')
  assert.ok(!r.srv.actions().includes('room_list'))
  assert.equal(r.app.state.consent.lead, consentLead({ inviter: '阿明', room: '案子' }))
  r.app.state.consent.agree = true
  r.login.signup = async () => ({ ok: false, reason: 'busy' })
  assert.equal(await r.app.signup(), 'unusable')
  assert.equal(r.app.state.text, LIFF_TEXT.busy)
  assert.ok(!r.srv.actions().includes('group_invite_accept'))
})

test('#4409 一對一邀請（沒有群組名）：說明改成邀請加入新群組', () => {
  assert.equal(consentLead({ inviter: '阿華', room: '' }), '阿華 邀請你加入一個新群組。')
  assert.equal(consentLead({ inviter: '', room: '案子' }), '對方 邀請你加入群組「案子」。')
})

test('#4409 畫出來：同意頁用開關元件（不是 checkbox），預設沒開、按鈕反灰；有隱私權政策連結；邀請路由標題是加入群組、一般路由是建立帳號', async () => {
  const r = rig()
  await r.app.openConsent(liffRoute(`/i/${CODE}`))
  let html = await render(r.app)
  assert.doesNotMatch(html, /type="checkbox"/)
  assert.match(html, new RegExp(`<h1 class="liff-title">${LIFF_TITLE.invite}</h1>`))
  assert.match(html, /阿明 邀請你加入群組「案子」。/)
  assert.match(html, new RegExp(`role="switch" class="asn-toggle" aria-checked="false" aria-label="${LIFF_CONSENT_TEXT.agree}"`))
  assert.match(html, new RegExp(`<a class="liff-link" href="${PRIVACY_POLICY_URL}">${LIFF_CONSENT_TEXT.policy}</a>`))
  assert.match(html, /<button type="button" class="asn-btn lv-primary" disabled>(<!--\[-->)?加入群組/)
  r.app.state.consent.agree = true
  html = await render(r.app)
  assert.match(html, /aria-checked="true"/)
  assert.match(html, /<button type="button" class="asn-btn lv-primary">(<!--\[-->)?加入群組/)

  const l = rig()
  await l.app.openConsent(liffRoute('/'))
  html = await render(l.app)
  assert.match(html, new RegExp(`<h1 class="liff-title">${LIFF_TITLE.signup}</h1>`))
  assert.match(html, new RegExp(LIFF_CONSENT_TEXT.lead))
  assert.match(html, new RegExp(`>(<!--\\[-->)?${LIFF_CONSENT_TEXT.create}`))
})

test('#4409 已經有帳號的人：加入頁沒有同意開關', async () => {
  const r = rig({ hasAccount: true })
  await r.login.boot()
  await r.app.open(liffRoute(`/i/${CODE}`))
  assert.equal(r.app.state.page, 'invite')
  assert.doesNotMatch(await render(r.app), /role="switch"|liff-link/)
})

test('#4409 掛畫面：開機說要同意就開同意頁再掛上', async () => {
  const r = rig()
  const mounted = []
  const Vue = { reactive: x => x, createApp: () => ({ mount: el => mounted.push(el) }) }
  const page = { location: { pathname: `/i/${CODE}` }, history: { pushState() {}, replaceState() {} }, addEventListener() {} }
  const m = mountLiff({ Vue, login: r.login, hostCall: async () => { throw new Error('不該打') }, page, log: quiet })
  assert.equal(await m.done, true)
  assert.equal(m.app.state.page, 'consent')
  assert.deepEqual(mounted, ['#app'])
})

test('#4409 頁面檔：同意開關的樣式表有載入；連結有樣式', () => {
  const html = read('../../ui/pages/liff/liff.html')
  assert.match(html, /<link rel="stylesheet" href="\.\.\/\.\.\/parts\/parts\.css">/)
  assert.match(read('../../ui/parts/parts.css'), /(^|})\.asn-toggle\{display:/m)
  assert.match(read('../../ui/parts/liff.css'), /(^|})\.liff-link\{/m)
})

test('#4409 白話對照：後台的 signup_consent_required 在前端是原因 consent，有自己的白話（續登時帳號不見了才會碰到）', async () => {
  assert.equal(LIFF_TEXT[LIFF_CONSENT_REASON], '要先同意 ASN 的隱私權政策才能建立帳號，請關掉再從 LINE 打開一次')
  const host = createLiffHost({ backend: { call: async () => { throw Object.assign(new Error('x'), { code: 'auth:signed_out' }) } }, login: { renew: async () => ({ ok: false, reason: LIFF_CONSENT_REASON }) } })
  await assert.rejects(host.invoke('relay_rooms', {}), e => e.message === LIFF_TEXT.consent)
})

test('#8459 群組結束或滿了的邀請：還沒有帳號的人一開始就看到原因，不會先建帳號；有帳號的人也一樣；滿了可以再試', async () => {
  for (const [shut, text, retry] of SHUT) {
    for (const hasAccount of [false, true]) {
      const { srv, login, app } = rig({ hasAccount, shut, preview: { valid: false, reason: shut } })
      const booted = await login.boot()
      const to = liffRoute(`/i/${CODE}`)
      await (booted.ok ? app.open(to) : app.openConsent(to))
      assert.deepEqual([app.state.page, app.state.text, app.state.retry], ['unusable', text, retry], `${shut} ${hasAccount}`)
      assert.equal(srv.hasAccount(), hasAccount)
      assert.ok(!srv.actions().includes('group_invite_accept'))
    }
  }
})
