import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as A from '../../ui/lib/account/host-approve.mjs'
import { CloudInvitePanel } from '../../ui/lib/account/cloud-invite.mjs'
import { AsnCloudPanel } from '../../ui/parts/cloud-panel.mjs'
import { CLOUD_TEXT, createMobileCloud } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { ATTRS_ANDROID } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

const BIND = { kind: 'bind', name: '機房甲', age_s: 125, replaces_key: false }
const HOST = { kind: 'host', name: null, age_s: 30 }
const CLOUD = { kind: 'cloud', name: '小真', age_s: 200 }
const NODES = { nodes: [] }
function fakeInvoke(peek) {
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'auth_status') return { signed_in: true, email: 'me@example.com' }
    if (cmd === 'cloud_agent_list') return NODES
    if (cmd === 'cloud_agent_peek') return typeof peek === 'function' ? peek(args.code) : peek
    if (cmd === 'cloud_agent_approve') return { id: 't9-box', name: '機房甲' }
    return null
  }
  return { calls, invoke, of: cmd => calls.filter(c => c[0] === cmd) }
}
const click = async (m, text) => {
  const b = m.findAll('button').find(x => x.textContent.trim() === text)
  assert.ok(b, `找不到按鈕「${text}」`)
  await m.trigger(b, 'click'); await settle()
}
const typeCode = async (m, code) => {
  const input = m.find('input[aria-label="設備碼"]') ?? m.find('input[aria-label="主機上顯示的設備碼"]')
  await m.trigger(input, 'input', { value: code })
  await m.trigger(input, 'change')
  await settle()
}
const buttons = m => m.findAll('button').map(b => b.textContent.trim())
const labels = m => m.findAll('input').map(i => i.getAttribute('aria-label'))

async function desktop(peek) {
  const be = fakeInvoke(peek)
  setHost(makeHost({ core: { invoke: be.invoke } }))
  const m = mountComponent(CloudInvitePanel, {})
  await settle()
  await click(m, '輸入設備碼核准主機')
  return { m, be, done: () => { m.unmount(); setHost(originalHost) } }
}
async function phone(peek) {
  const be = fakeInvoke(peek)
  setHost(makeHost({ core: { invoke: be.invoke } }))
  const TAG = read('app/ui/pages/m/m.html').match(/<asn-cloud-panel\s[^>]*>/)?.[0]
  assert.ok(TAG.includes('@look="cloud.look"'), 'm.html 要接 look')
  const Host = {
    components: { AsnCloudPanel },
    setup() {
      const { reactive } = globalThis.Vue
      const cloud = createMobileCloud({ api: { list: async () => NODES, create: async () => ({}), revoke: async () => ({}), rename: async () => '', peek: code => be.invoke('cloud_agent_peek', { code }), approve: (code, name, nodeId, bind) => be.invoke('cloud_agent_approve', { code, name, nodeId, bind }) }, status: async () => ({ signed_in: true }), clip: { write: async () => {} }, reactive })
      void cloud.load()
      return { cloud, cloudSt: cloud.state, cloudLayout: ATTRS_ANDROID.layout, CLOUD_TEXT, CLOUD_COPY_NOTE: '', CLOUD_INVITE_NOTE: '' }
    },
    template: `<div>${TAG}</asn-cloud-panel></div>`,
  }
  const m = mountComponent(Host)
  await settle()
  await click(m, CLOUD_TEXT.approveBtn)
  return { m, be, done: () => { m.unmount(); setHost(originalHost) } }
}
const press = async (m, text) => {
  const b = m.findAll('button').find(x => x.textContent.trim() === text)
  assert.ok(b, `找不到按鈕「${text}」`)
  await m.trigger(b, 'pointerdown')
}
const GO = { 電腦: ['核准', desktop], 手機: [CLOUD_TEXT.approveGo, phone] }

for (const [name, [go, shell]] of Object.entries(GO)) {
  test(`${name}：綁定類型畫面——名稱、時間、說明、警告都在，沒有指紋，名字欄隱藏，按確認才送且帶 bind:true`, async () => {
    const s = await shell({ ...BIND, replaces_key: true, fingerprint: 'AA:BB:CC:DD', pubkey: 'PUBKEYDATA' })
    try {
      await typeCode(s.m, 'abcd2345')
      const text = s.m.container.textContent
      assert.ok(text.includes('你的設備「機房甲」') && /2 分鐘前（約 \d\d:\d\d）出現/.test(text))
      assert.ok(text.includes(A.BIND_TEXT.confirm) && text.includes(A.BIND_TEXT.replaces))
      assert.ok(!/AA:BB|PUBKEYDATA|指紋/.test(text))
      assert.ok(buttons(s.m).includes('確認') && !buttons(s.m).includes(go))
      assert.equal(labels(s.m).length, 1, '只剩設備碼欄位')
      assert.deepEqual(s.be.of('cloud_agent_approve'), [], '預覽時不送核准')
      await click(s.m, '確認')
      const sent = s.be.of('cloud_agent_approve')
      assert.equal(sent.length, 1)
      assert.equal(sent[0][1].code, 'ABCD-2345')
      assert.equal(sent[0][1].bind, true)
      assert.ok(!sent[0][1].name && !sent[0][1].nodeId, '不送名字與節點代號')
      assert.ok(s.m.container.textContent.includes('是你本人的設備'))
    } finally { s.done() }
  })
  test(`${name}：一般主機與雲端代理畫面——主機有條件的本人設備句、代理沒有；核准不帶綁定旗標`, async () => {
    const h = await shell(HOST)
    try {
      await typeCode(h.m, 'abcd2345')
      assert.ok(h.m.container.textContent.includes(A.HOST_CONFIRM_TEXT) && h.m.container.textContent.includes('一台無畫面主機'))
      assert.ok(buttons(h.m).includes(go) && labels(h.m).length === 3, '名字與節點代號欄在')
      const name = h.m.findAll('input').find(i => i.getAttribute('aria-label') !== null && /名字/.test(i.getAttribute('aria-label')))
      await h.m.trigger(name, 'input', { value: '機房乙' })
      await click(h.m, go)
      assert.equal(h.be.of('cloud_agent_approve')[0][1].bind === true, false)
      assert.equal(h.be.of('cloud_agent_approve')[0][1].name, '機房乙')
    } finally { h.done() }
    const c = await shell(CLOUD)
    try {
      await typeCode(c.m, 'abcd2345')
      assert.ok(c.m.container.textContent.includes('雲端代理「小真」') && !c.m.container.textContent.includes(A.HOST_CONFIRM_TEXT))
    } finally { c.done() }
  })
  test(`${name}：按下確認的當下就記住顯示說明的碼——改碼後先失焦預覽、才放開，不送`, async () => {
    const s = await shell(code => (code === 'ABCD-2345' ? BIND : { ...BIND, name: '另一台' }))
    try {
      await typeCode(s.m, 'abcd2345')
      const input = s.m.find('input[aria-label="設備碼"]') ?? s.m.find('input[aria-label="主機上顯示的設備碼"]')
      await s.m.trigger(input, 'input', { value: 'WXYZ6789' })
      await press(s.m, '確認')
      await s.m.trigger(input, 'change')
      await settle()
      await click(s.m, '確認')
      assert.deepEqual(s.be.of('cloud_agent_approve'), [], '沒看過新那組的說明就不送')
      assert.ok(s.m.container.textContent.includes('另一台') && s.m.container.textContent.includes(A.CODE_CHANGED_TEXT))
      await click(s.m, '確認')
      assert.equal(s.be.of('cloud_agent_approve').length, 1)
      assert.equal(s.be.of('cloud_agent_approve')[0][1].code, 'WXYZ-6789')
    } finally { s.done() }
  })
  test(`${name}：觸控事件順序（按下、放開、離開沒按著、滑鼠事件、改動、點擊）——查詢中按下、放開前回來，新碼不送`, async () => {
    const s = await shell(code => (code === 'ABCD-2345' ? BIND : { ...BIND, name: '另一台' }))
    try {
      await typeCode(s.m, 'abcd2345')
      const input = s.m.find('input[aria-label="設備碼"]') ?? s.m.find('input[aria-label="主機上顯示的設備碼"]')
      const b = s.m.findAll('button').find(x => x.textContent.trim() === '確認')
      await s.m.trigger(input, 'input', { value: 'WXYZ6789' })
      await s.m.trigger(b, 'pointerdown', { buttons: 1 })
      await s.m.trigger(input, 'change')
      await settle()
      await s.m.trigger(b, 'pointerup', { buttons: 0 })
      await s.m.trigger(b, 'pointerleave', { buttons: 0 })
      await s.m.trigger(b, 'mousedown', { buttons: 1 })
      await s.m.trigger(input, 'change')
      await s.m.trigger(b, 'click')
      await settle()
      assert.deepEqual(s.be.of('cloud_agent_approve'), [])
      assert.ok(s.m.container.textContent.includes(A.CODE_CHANGED_TEXT))
    } finally { s.done() }
  })
  test(`${name}：按著移開按鈕不作廢按下的記錄（離開事件不算）；取消事件才作廢`, async () => {
    const s = await shell(code => (code === 'ABCD-2345' ? BIND : { ...BIND, name: '另一台' }))
    try {
      await typeCode(s.m, 'abcd2345')
      const b = s.m.findAll('button').find(x => x.textContent.trim() === '確認')
      const input = s.m.find('input[aria-label="設備碼"]') ?? s.m.find('input[aria-label="主機上顯示的設備碼"]')
      await s.m.trigger(b, 'pointerdown', { buttons: 1 })
      await s.m.trigger(input, 'input', { value: 'WXYZ6789' })
      await s.m.trigger(input, 'change')
      await settle()
      await s.m.trigger(b, 'pointerleave', { buttons: 1 })
      await s.m.trigger(b, 'click')
      await settle()
      assert.deepEqual(s.be.of('cloud_agent_approve'), [], '離開事件沒有作廢記錄')
      await s.m.trigger(b, 'pointerdown', { buttons: 1 })
      await s.m.trigger(b, 'pointercancel', { buttons: 0 })
      await click(s.m, '確認')
      assert.equal(s.be.of('cloud_agent_approve').length, 1)
      assert.equal(s.be.of('cloud_agent_approve')[0][1].code, 'WXYZ-6789')
    } finally { s.done() }
  })
  test(`${name}：重新查詢期間說明節點還在、只標成看不見佔位；回來才換`, async () => {
    let release
    const s = await shell(code => (code === 'ABCD-2345' ? BIND : new Promise(r => { release = () => r({ ...BIND, name: '另一台' }) })))
    try {
      await typeCode(s.m, 'abcd2345')
      const input = s.m.find('input[aria-label="設備碼"]') ?? s.m.find('input[aria-label="主機上顯示的設備碼"]')
      await s.m.trigger(input, 'input', { value: 'WXYZ6789' })
      await s.m.trigger(input, 'change')
      await settle()
      assert.ok(s.m.find('.av-hold'), '查詢中標成佔位')
      assert.ok(s.m.container.textContent.includes('機房甲') && buttons(s.m).includes('確認'), '舊說明節點與按鈕字樣還在')
      release()
      await settle()
      assert.ok(!s.m.find('.av-hold'))
      assert.ok(s.m.container.textContent.includes('另一台') && !s.m.container.textContent.includes('機房甲'))
    } finally { s.done() }
  })
  test(`${name}：認不出類型——提示白話、沒有核准鈕`, async () => {
    const u = await shell({ kind: 'unknown', raw: 'other' })
    try {
      await typeCode(u.m, 'abcd2345')
      assert.ok(u.m.container.textContent.includes(A.UNKNOWN_KIND_TEXT))
      assert.ok(!buttons(u.m).includes(go) && !buttons(u.m).includes('確認'))
      assert.equal(u.be.of('cloud_agent_approve').length, 0)
    } finally { u.done() }
  })
  test(`${name}：預覽中途沒送核准、取消後回到清單`, async () => {
    const s = await shell(BIND)
    try {
      await typeCode(s.m, 'abcd2345')
      await click(s.m, go === '核准' ? '取消' : CLOUD_TEXT.cancel)
      assert.equal(s.be.of('cloud_agent_approve').length, 0)
      assert.ok(!s.m.container.textContent.includes('綁定短碼'))
    } finally { s.done() }
  })
}

test('m.html 的雲端代理元件接了預覽事件（手機與電腦同一份畫面）', () => {
  assert.ok(jsSource('ui/pages/m/m.js').includes('createMobileCloud') || read('app/ui/pages/m/m.html').includes('@look="cloud.look"'))
  assert.ok(read('app/ui/lib/account/cloud-invite.mjs').includes('@look="look"'))
})

test('電腦：名字欄按 Enter 送出屬於鍵盤送出，不沿用舊的按下記錄（按下後拖開沒放、改碼、重打原碼）', async () => {
  let n = 0
  let release
  const s = await desktop(code => { if (code === 'WXYZ-6789') return HOST; return ++n === 1 ? HOST : new Promise(r => { release = () => r(HOST) }) })
  try {
    await typeCode(s.m, 'abcd2345')
    const input = s.m.find('input[aria-label="設備碼"]')
    const name = s.m.find('input[aria-label="主機的名字"]')
    await s.m.trigger(name, 'input', { value: '機房乙' })
    const b = s.m.findAll('button').find(x => x.textContent.trim() === '核准')
    await s.m.trigger(b, 'pointerdown', { buttons: 1 })
    await typeCode(s.m, 'wxyz6789')
    await typeCode(s.m, 'abcd2345')
    await s.m.trigger(name, 'keydown', { key: 'Enter' })
    release()
    await settle()
    assert.deepEqual(s.be.of('cloud_agent_approve'), [])
    assert.ok(input && s.m.container.textContent.includes(A.CODE_CHANGED_TEXT))
  } finally { s.done() }
})
