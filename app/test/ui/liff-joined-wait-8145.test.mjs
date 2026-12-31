import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { createLiffApp, LiffApp, LIFF_CONSENT_TEXT, LIFF_JOINED_FAIL } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { createLiffLogin } from '../../ui/lib/liff/liff-login.mjs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { STATUS_TEXT } from '../../ui/lib/core/ui-kit.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const CODE = 'Abcdefgh12345678_-xy'
const ROOM = { id: 'r1', name: '案子', members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread: 0 }], last_seq: 1 }
const quiet = () => {}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)) }
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: k => void m.delete(k) } }

function guest({ account = false, joined = false } = {}) {
  let known = account
  const lists = []
  const clock = { t: 1_000_000, ticks: [] }
  const reply = (status, body) => new Response(JSON.stringify(body), { status })
  const answers = {
    liff_login: body => (known || body.consent ? (known = true, reply(200, { access_token: 'tok' })) : reply(409, { error: 'signup_consent_required' })),
    liff_invite_preview: () => reply(200, { valid: true, inviter_name: '阿明', room_name: '案子' }),
    group_invite_preview: () => reply(200, joined ? { joined: true, room_id: 'r1' } : { kind: 'room', room_name: '案子', inviter_name: '阿明' }),
    group_invite_accept: () => reply(200, { room_id: 'r1' }),
    room_list: () => new Promise(res => lists.push(ok => res(ok ? reply(200, { rooms: [ROOM] }) : reply(503, { error: 'unavailable' })))),
    room_read: () => reply(200, { messages: [] }),
  }
  const fetchFn = async (url, init) => answers[new URL(url).searchParams.get('action')](init.body ? JSON.parse(init.body) : null)
  const session = createWebSession({ storage: memory() })
  const sdk = { init: async () => {}, isLoggedIn: () => true, isInClient: () => true, getIDToken: () => 'aaaaaaaa.bbbbbbbb.cccccccc', getDecodedIDToken: () => ({ exp: Infinity }) }
  const login = createLiffLogin({ sdk, liffId: 'x', base: BASE, session, fetchFn, log: quiet })
  const host = createLiffHost({ backend: createBackend({ base: BASE, session, fetchFn, log: quiet }), login })
  let app
  const m = mountComponent(LiffApp, Vue => ({ app: app = createLiffApp({ hostCall: host.invoke, nav: quiet, login, reactive: Vue.reactive, log: quiet, now: () => clock.t, every: fn => clock.ticks.push(fn) }) }))
  return {
    app, m, login,
    text: () => m.container.textContent.replace(/\s+/g, ' ').trim(),
    buttons: () => m.findAll('button').map(b => b.textContent.trim()),
    press: async label => { await m.trigger(m.findByText(label), 'click'); await settle() },
    waiting: () => lists.length,
    pass: async ms => { clock.t += ms; for (const f of clock.ticks) f(); await settle() },
    list: async (ok, n = 1) => { assert.equal(lists.length, n, '同時只讀一次清單'); lists.shift()(ok); await settle() },
  }
}

const paths = {
  '第一次進來的人，勾同意後按加入群組': async () => {
    const g = guest()
    assert.equal((await g.login.boot()).reason, 'consent')
    await g.app.openConsent(liffRoute(`/i/${CODE}`))
    g.app.state.consent.agree = true
    await settle()
    await g.press(LIFF_CONSENT_TEXT.join)
    return g
  },
  '已有帳號的人按加入群組': async () => {
    const g = guest({ account: true })
    await g.login.boot()
    await g.app.open(liffRoute(`/i/${CODE}`))
    await settle()
    await g.press('加入群組')
    return g
  },
  '早就加入的人再點一次邀請': async () => {
    const g = guest({ account: true, joined: true })
    await g.login.boot()
    void g.app.open(liffRoute(`/i/${CODE}`))
    await settle()
    return g
  },
  '建好帳號才發現早就加入': async () => {
    const g = guest({ joined: true })
    await g.login.boot()
    await g.app.openConsent(liffRoute(`/i/${CODE}`))
    g.app.state.consent.agree = true
    await settle()
    await g.press(LIFF_CONSENT_TEXT.join)
    return g
  },
}

for (const [who, arrive] of Object.entries(paths)) {
  test(`#8145 ${who}：群組還在讀時寫讀取中、沒有任何按鈕，讀到就進群組`, async () => {
    const g = await arrive()
    try {
      assert.deepEqual([g.text(), g.buttons()], [STATUS_TEXT.loading, []])
      await g.list(true)
      assert.equal(g.app.state.page, 'room')
      assert.equal(g.m.find('.liff-title').textContent, '案子')
    } finally { g.m.unmount() }
  })

  test(`#8145 ${who}：清單讀不到時說已經加入、可以再讀一次；再讀時又寫讀取中，讀到就進群組`, async () => {
    const g = await arrive()
    try {
      await g.list(false)
      assert.deepEqual([g.text(), g.buttons()], [`${LIFF_JOINED_FAIL}${STATUS_TEXT.retry}回群組清單`, [STATUS_TEXT.retry, '回群組清單']])
      await g.press(STATUS_TEXT.retry)
      assert.deepEqual([g.text(), g.buttons()], [STATUS_TEXT.loading, []])
      await g.list(false)
      assert.ok(g.text().startsWith(LIFF_JOINED_FAIL))
      await g.press(STATUS_TEXT.retry)
      await g.list(true)
      assert.equal(g.m.find('.liff-title').textContent, '案子')
    } finally { g.m.unmount() }
  })
}

test('#8145 #8458 不是剛加入的群組讀不到清單，不說已經加入，說讀到就會自動打開', async () => {
  const g = guest({ account: true })
  try {
    await g.login.boot()
    void g.app.open(liffRoute('/c/r1'))
    await settle()
    await g.list(false)
    assert.equal(g.text(), `現在讀不到這個群組，讀到就會自動打開${STATUS_TEXT.retry}回群組清單`)
    await g.pass(10_000)
    await g.list(true)
    assert.equal(g.m.find('.liff-title')?.textContent, '案子', '不用按重試')
  } finally { g.m.unmount() }
})

for (const [who, arrive] of Object.entries(paths)) {
  test(`#8150 ${who}：清單讀不到，不用按重試，讀到就自動進群組`, async () => {
    const g = await arrive()
    try {
      await g.list(false)
      await g.pass(10_000)
      assert.ok(g.text().startsWith(LIFF_JOINED_FAIL), '自己再讀的時候這句還在')
      await g.list(false)
      assert.ok(g.text().startsWith(LIFF_JOINED_FAIL))
      await g.pass(10_000)
      assert.equal(g.waiting(), 0, '連續讀不到就隔久一點再讀')
      await g.pass(10_000)
      await g.list(true)
      assert.equal(g.m.find('.liff-title')?.textContent, '案子')
      await g.pass(60_000)
      assert.equal(g.waiting(), 1, '進了群組照舊定時讀')
    } finally { g.m.unmount() }
  })
}

test('#8150 有人說話的通知一到也會再讀，讀到就進群組', async () => {
  const g = await paths['已有帳號的人按加入群組']()
  try {
    await g.list(false)
    void g.app.ring({ kind: 'room' })
    await settle()
    await g.list(true)
    assert.equal(g.app.state.page, 'room')
  } finally { g.m.unmount() }
})

test('#8150 清單讀到一半人已經回到群組清單：晚回來的不把人拉進群組', async () => {
  const g = await paths['已有帳號的人按加入群組']()
  try {
    await g.list(false)
    await g.pass(10_000)
    void g.app.open(liffRoute('/'))
    await settle()
    assert.equal(g.waiting(), 2)
    await g.list(true, 2)
    await g.list(true)
    assert.equal(g.app.state.page, 'list')
    assert.ok(g.text().includes('案子'))
  } finally { g.m.unmount() }
})
