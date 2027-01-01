import test from 'node:test'
import assert from 'node:assert/strict'
import { NarrowProfile } from '../../ui/lib/roster/narrow-profile.mjs'
import { COLLAB_TEXT } from '../../ui/lib/rooms/collab.mjs'
import { PHOTO_LOCATION_KEY } from '../../ui/lib/settings/account-security.mjs'
import { SecurityAccountPanel } from '../../ui/lib/settings/security-account-panel.mjs'
import { SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function profile(save) {
  const sent = []
  const api = {
    status: async () => ({ signed_in: true, email: 'a@example.com' }),
    accountInfo: async () => ({ owner_name: '阿明' }),
    setAccountName: v => { sent.push(v); return save(v) },
  }
  const m = mountComponent(NarrowProfile, { api, st: { status: 'online', avSelf: 'x' } })
  await settle(m)
  const box = () => m.find('.m-form input[maxlength="40"]')
  const type = v => m.trigger(box(), 'input', { value: v })
  const leave = async () => { await m.trigger(box(), 'change'); await settle(m) }
  return { m, sent, box, type, leave, form: () => m.find('.m-form').textContent, again: () => m.findByText('再存一次') }
}
const pending = () => { const list = []; return [() => new Promise((ok, no) => list.push({ ok, no })), list] }

test('#8488 我的名字：存檔還沒回來就接著打，補的字留著；離開那一格後存到的是最後打的', async () => {
  const [save, waits] = pending()
  const p = await profile(save)
  try {
    assert.equal(p.box().value, '阿明')
    await p.type('阿明二')
    await p.leave()
    assert.match(p.form(), /存檔中/)
    await p.type('阿明二號')
    waits[0].ok('阿明二')
    await settle(p.m)
    assert.equal(p.box().value, '阿明二號')
    assert.doesNotMatch(p.form(), /存檔中/)
    await p.leave()
    waits[1].ok('阿明二號')
    await settle(p.m)
    assert.deepEqual([p.sent, p.box().value], [['阿明二', '阿明二號'], '阿明二號'])
  } finally { p.m.unmount() }
})

test('#8488 我的名字：存檔中又改了兩次，一次只送一個，存完再送最後那個', async () => {
  const [save, waits] = pending()
  const p = await profile(save)
  try {
    for (const v of ['一號', '二號', '三號']) { await p.type(v); await p.leave() }
    assert.deepEqual(p.sent, ['一號'])
    waits[0].ok('一號')
    await settle(p.m)
    assert.deepEqual(p.sent, ['一號', '三號'])
    waits[1].ok('三號')
    await settle(p.m)
    assert.deepEqual([p.sent.length, p.box().value, p.m.find('.m-who').textContent], [2, '三號', '三號'])
  } finally { p.m.unmount() }
})

test('#8488 我的名字：存檔中改回原本的名字，存好回來時不會被換成剛存的，最後存回原本的', async () => {
  const [save, waits] = pending()
  const p = await profile(save)
  try {
    await p.type('一號')
    await p.leave()
    await p.type('阿明')
    waits[0].ok('一號')
    await settle(p.m)
    assert.equal(p.box().value, '阿明')
    await p.leave()
    waits[1].ok('阿明')
    await settle(p.m)
    assert.deepEqual([p.sent, p.m.find('.m-who').textContent], [['一號', '阿明'], '阿明'])
  } finally { p.m.unmount() }
})

test('#8488 我的名字：斷線存不成，打的字留著、寫原因，按「再存一次」存得進去', async () => {
  let down = true
  const p = await profile(async v => { if (down) throw new Error('連不上，請檢查網路'); return v })
  try {
    await p.type('新名字')
    await p.leave()
    assert.equal(p.box().value, '新名字')
    assert.match(p.m.find('.asn-status.k-fail').textContent, /連不上/)
    down = false
    await p.m.trigger(p.again(), 'click')
    await settle(p.m)
    assert.deepEqual([p.sent, p.box().value, p.m.findAll('.asn-status.k-fail').length, Boolean(p.again())], [['新名字', '新名字'], '新名字', 0, false])
    assert.equal(p.m.find('.m-who').textContent, '新名字')
  } finally { p.m.unmount() }
})

async function collab() {
  const back = { defaults: { ask: 10, exec: 3 }, sent: [], down: false }
  const api = { act: async (a, body) => {
    if (back.down) throw new Error('network error')
    if (a !== 'group_card_default_set') return { defaults: back.defaults && { ...back.defaults }, rows: [] }
    back.sent.push(body)
    back.defaults = { ...body }
    return { ...body }
  } }
  const screen = { visible: () => true, refresh: async () => {}, onVisibility: () => () => {} }
  const m = mountComponent(AsnCollabPanel, { api, screen })
  await settle(m)
  const boxes = () => m.findAll('.collab-defaults input')
  const set = async (i, v) => { boxes()[i].value = v; await m.trigger(boxes()[i], 'change') }
  const save = async () => { await m.trigger(m.findByText(COLLAB_TEXT.save), 'click'); await settle(m) }
  return { m, back, set, save, shown: () => boxes().map(b => b.value), text: () => m.find('.collab-defaults').textContent }
}

test('#8488 協作預設張數：手機剛把執行卡改成 0，電腦只改詢問卡，存完執行卡還是 0', async () => {
  const p = await collab()
  try {
    p.back.defaults = { ask: 10, exec: 0 }
    await p.set(0, '20')
    await p.save()
    assert.deepEqual([p.back.sent, p.shown()], [[{ ask: 20, exec: 0 }], ['20', '0']])
    p.back.defaults = { ask: 5, exec: 0 }
    await p.set(1, '2')
    await p.save()
    assert.deepEqual([p.back.sent.at(-1), p.shown()], [{ ask: 5, exec: 2 }, ['5', '2']])
  } finally { p.m.unmount() }
})

test('#8488 協作預設張數：正在改詢問卡時，執行卡照後台的更新，改到一半的詢問卡不動', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const p = await collab()
  try {
    await p.set(0, '20')
    p.back.defaults = { ask: 7, exec: 0 }
    t.mock.timers.tick(60_000)
    await settle(p.m)
    assert.deepEqual(p.shown(), ['20', '0'])
  } finally { p.m.unmount() }
})

test('#8488 協作預設張數：存檔前讀不到最新的就不存，打的數字留著、寫原因', async () => {
  const p = await collab()
  try {
    await p.set(0, '20')
    p.back.defaults = null
    await p.save()
    assert.deepEqual([p.back.sent, p.shown()], [[], ['20', '3']])
    assert.ok(p.text().includes(COLLAB_TEXT.readFailed) && !p.text().includes(COLLAB_TEXT.saved))
    p.back.down = true
    await p.save()
    assert.deepEqual([p.back.sent, p.shown()], [[], ['20', '3']])
    p.back.down = false
    p.back.defaults = { ask: 10, exec: 1 }
    await p.save()
    assert.deepEqual([p.back.sent, p.shown()], [[{ ask: 20, exec: 1 }], ['20', '1']])
  } finally { p.m.unmount() }
})

test('#8488 手機的安全性頁開著時，別台改的一分鐘內跟上；剛按的不會被晚到的舊值蓋掉；讀不到就留著；離開就停', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const store = { [PHOTO_LOCATION_KEY]: false, remote_launch: true, mobile_view: true, perm_phone: true, remote_control: true, allow_switch: true }
  let reads = 0, held = null, down = false, seen = true
  const api = {
    status: async () => ({ signed_in: true }),
    getAccountSecurity: async () => { reads++; const now = { ...store }; await held; if (down) throw new Error('連不上'); return now },
    setAccountSecurity: async (key, v) => { store[key] = v; return { ...store } },
  }
  const screen = { visible: () => seen, refresh: async () => {}, onVisibility: () => () => {} }
  const m = mountComponent(SecurityAccountPanel, { api, editable: true, phoneRows: true, screen })
  const box = () => m.findAll('button.asn-toggle').find(e => e.getAttribute('aria-label') === SECURITY_TEXT.mobileView)
  const minute = async () => { t.mock.timers.tick(60_000); await settle(m) }
  await settle(m)
  store.mobile_view = false
  await minute()
  assert.equal(box().getAttribute('aria-checked'), 'false')
  let open
  held = new Promise(r => { open = r })
  await minute()
  held = null
  await m.trigger(box(), 'click')
  await settle(m)
  open()
  await settle(m)
  assert.equal(box().getAttribute('aria-checked'), 'true')
  down = true
  await minute()
  assert.deepEqual([box().getAttribute('aria-checked'), box().disabled, m.findAll('.k-fail').length], ['true', false, 0])
  seen = false
  const before = reads
  await minute()
  assert.equal(reads, before)
  seen = true
  m.unmount()
  t.mock.timers.tick(180_000)
  await new Promise(r => setTimeout(r, 0))
  assert.equal(reads, before)
})

test('#8488 手機的安全性頁一開始讀不到，連上之後自己好，不用離開再進來', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let down = true
  const api = { status: async () => ({ signed_in: true }), getAccountSecurity: async () => { if (down) throw new Error('連不上'); return { [PHOTO_LOCATION_KEY]: true } } }
  const m = mountComponent(SecurityAccountPanel, { api })
  try {
    await settle(m)
    assert.equal(m.findAll('.k-fail').length, 1)
    down = false
    t.mock.timers.tick(60_000)
    await settle(m)
    assert.deepEqual([m.findAll('.k-fail').length, m.find('button.asn-toggle').getAttribute('aria-checked')], [0, 'true'])
  } finally { m.unmount() }
})
