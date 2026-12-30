import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const calls = []
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'auth_status') return { signed_in: true, email: 'a@example.com' }
      if (cmd === 'auth_account_info') return { email: 'a@example.com', owner_name: '小明', created: '', node_count: 1, this_node_mine: true }
      if (cmd === 'auth_account_name_set') return args.name
      if (cmd === 'autostart_get') return false
      return null
    },
  },
}
const { AsnProfilePanel } = await import('../../ui/parts/profile-panel.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PLATFORMS = [['desktop'], ['android'], ['web']]
const SKINS = ['aero', 'modern', 'line']
const DOC = { globals: { Document: class FakeDocument {} } }
const STACK_PROPS = { meAv: 'data:x', status: 'online', name: '小明', nameDraft: '小明', accountText: '已登入：a@example.com', statusValue: 'online', statusOptions: { online: '線上', busy: '忙碌' }, psm: '' }

for (const [pname] of PLATFORMS) {
  for (const skin of SKINS) {
    test(`AsnProfilePanel 在 ${pname} × ${skin} 都能渲染，三個平台同一份卡片版面`, () => {
      const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS })
      try {
        m.document.documentElement.setAttribute('data-skin', skin)
        assert.ok(m.container.textContent.length > 0)
        assert.ok(m.find('.m-card.m-card-av') && m.find('.m-card.m-form') && m.find('.m-logout'))
        assertNoEl(m, '.av-set')
      } finally { m.unmount() }
    })
  }
}

test('手機版面（stack）：大頭貼卡 → 名字與帳號卡 → 狀態與個人訊息卡 → 登出；字照搬家前，沒有叫醒上限（#3539）', () => {
  const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS, hasUpload: true, avMsg: '好了', nameErr: '名字不能是空的' })
  try {
    const top = [...m.container.children].map(e => e.className || e.tagName.toLowerCase())
    assert.deepEqual(top.filter(x => /m-card|m-logout/.test(x)), ['m-card m-card-av', 'm-card m-form', 'm-card m-form', 'm-logout'])
    assert.equal(m.find('.m-who').textContent, '小明')
    assert.equal(m.find('.m-hint').textContent, '點一下換大頭貼')
    assert.equal(m.find('.m-link').textContent, '改回自動產生')
    assert.equal(m.find('.m-card-av p.m-note').getAttribute('role'), 'status')
    assert.equal(m.find('.m-av-big').getAttribute('aria-label'), '換大頭貼')
    assert.equal(m.find('.m-pic-lg').getAttribute('width'), '112')
    const labels = m.findAll('.m-form > label').map(l => l.firstChild.textContent)
    assert.deepEqual(labels, ['我的名字', '狀態', '個人訊息'])
    assertNoEl(m, '.m-form input[type="number"]', '叫醒上限的數字框已拿掉（#3539）')
    const cards = m.findAll('.m-form')
    assert.equal(cards.length, 2, '名字與帳號一張卡，狀態與個人訊息一張卡')
    assert.ok(cards[0].querySelector('input[maxlength="40"]'), '名字那張卡有名字輸入框')
    assert.deepEqual(m.findAll('.m-form > p').map(p => p.className + ':' + p.textContent), ['asn-status k-fail:名字不能是空的', 'm-acct:已登入：a@example.com'])
    assert.deepEqual(m.findAll('.m-form p.asn-status.k-fail').map(p => p.getAttribute('role')), ['alert'])
    assert.deepEqual(m.findAll('.m-form select option').map(o => o.textContent), ['線上', '忙碌'])
    assert.equal(m.find('.m-form input[placeholder="輸入個人訊息"]').getAttribute('maxlength'), '60')
    for (const i of m.findAll('.m-form input[maxlength="40"]')) assert.equal(i.getAttribute('enterkeyhint'), 'done')
  } finally { m.unmount() }
  const n = mountComponent(AsnProfilePanel, { ...STACK_PROPS, hasUpload: false })
  try {
    assertNoEl(n, '.m-link', '沒上傳過沒有「改回自動產生」')
    assertNoEl(n, '.asn-status.k-fail')
  } finally { n.unmount() }
})

test('事件送對：大頭貼選檔原封送出、移除、名字改完送 commit、登出', async () => {
  const s = mountComponent(AsnProfilePanel, { ...STACK_PROPS, hasUpload: true }, DOC)
  try {
    await s.trigger(s.find('.m-link'), 'click')
    assert.equal(s.emitted('remove-avatar').length, 1)
    await s.trigger(s.find('input[type="file"]'), 'change')
    assert.equal(s.emitted('pick-avatar').length, 1)
    const name = s.find('.m-form input[maxlength="40"]')
    await s.trigger(name, 'input', { value: '新名字' })
    assert.deepEqual(s.emitted('update:nameDraft'), [['新名字']], 'v-model：輸入就送 update')
    await s.trigger(name, 'change')
    assert.equal(s.emitted('commit-name').length, 1)
    await s.trigger(s.find('.m-form select'), 'change', { value: 'busy' })
    assert.deepEqual(s.emitted('update:statusValue'), [['busy']])
    await s.trigger(s.find('.m-form input[placeholder="輸入個人訊息"]'), 'input', { value: '開會中' })
    assert.deepEqual(s.emitted('update:psm'), [['開會中']])
    await s.trigger(s.findByText('登出'), 'click')
    assert.equal(s.emitted('logout').length, 1)
  } finally { s.unmount() }
})

test('手機的輸入框仍是 v-model：元素上不會多出 HTML 的 value／checked 屬性', () => {
  const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS })
  try {
    for (const i of m.findAll('.m-form input')) assert.equal(i.hasAttribute('checked'), false)
    assert.equal(m.find('.m-form input[maxlength="40"]').value, '小明')
    assert.equal(m.find('.m-form select').value, 'online')
  } finally { m.unmount() }
})

test('版面接線（電腦殼）：真的掛載設定頁的「個人」頁，畫的是同一份卡片版面；沒有舊的電腦版區塊，正在聽的歌是同一份版面裡自成一列的開關', async () => {
  calls.length = 0
  const st = { status: 'online', avBusy: false, hasUpload: true, avMsg: '', nowPlaying: { on: true } }
  const m = mountComponent(SettingsPanel, { st, catKey: 'me', meAv: 'data:x', profileApi: authApi }, DOC)
  try {
    await waitFor(() => m.find('.m-card-av') && m.find('.m-logout button'), { what: '個人頁載入完' })
    for (const sel of ['.av-set', '.np-set']) assertNoEl(m, sel)
    assert.equal(m.findAll('[role="switch"]').length, 1, '個人頁只有正在聽的歌這一個開關')
    await m.trigger(m.find('.m-link'), 'click')
    assert.deepEqual(m.emitted('act').at(-1), ['avatar-remove', undefined])
    await m.trigger(m.find('input[type="file"]'), 'change')
    assert.equal(m.emitted('avatar-file').length, 0)
  } finally { m.unmount() }
})

test('殼的模板不再自己畫「個人」頁：沒有 asn-profile-panel 的第二份，元件裡也沒有電腦版的區塊；字只在元件裡', () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  const comp = read('../../ui/parts/profile-panel.mjs')
  assert.ok(!panel.includes('<asn-profile-panel'))
  for (const s of ['av-set', 'np-set', '選擇圖片', 'v-if="!stack"']) assert.ok(!comp.includes(s), `元件還留著 ${s}`)
  for (const s of ['m-card-av', 'm-logout', '點一下換大頭貼', '個人訊息']) assert.ok(comp.includes(s), `元件缺 ${s}`)
})

test('每一個掛設定面板的頁面（名單頁寬版、名單頁窄版、分離的設定視窗）都交進帳號指令，「個人」頁才畫得出來', () => {
  const tags = [...(read('../../ui/pages/list/list.html').match(/<settings-panel [^>]*>/g) ?? []), ...(read('../../ui/pages/panel/panel.html').match(/<settings-panel [^>]*>/g) ?? [])]
  assert.equal(tags.length, 3)
  for (const t of tags) assert.ok(t.includes(':profile-api="authApi"'), t.slice(0, 80))
  assert.match(read('../../ui/pages/panel/panel.js'), /st, meAv, caps, ctl, authApi, RESIZE_DIRS,/)
})

test('正在聽的歌（個人頁自成一列）：只在電腦與網頁畫、說明收在「？」裡、按開關送 now-playing', async () => {
  const label = '顯示正在聽的歌'
  const off = mountComponent(AsnProfilePanel, { ...STACK_PROPS }, DOC)
  try { assert.equal(off.findAll('[role="switch"]').length, 0, '手機不給這一列') } finally { off.unmount() }
  const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS, nowPlayingRow: true, nowPlaying: false }, DOC)
  try {
    const box = m.find(`[role="switch"][aria-label="${label}"]`)
    assert.ok(box)
    assert.equal(box.getAttribute('aria-checked'), 'false')
    await m.trigger(m.find(`.asn-help[aria-label="${label}說明"]`), 'click')
    assert.ok(m.container.textContent.includes('你自己的名字下面會顯示'))
    await m.trigger(box, 'click')
    assert.deepEqual(m.emitted('now-playing'), [[true]])
  } finally { m.unmount() }
  const locked = mountComponent(AsnProfilePanel, { ...STACK_PROPS, nowPlayingRow: true, locked: true }, DOC)
  try {
    assert.ok(locked.find(`[role="switch"][aria-label="${label}"]`).classList.contains('is-disabled'))
    await locked.trigger(locked.find(`.asn-help[aria-label="${label}說明"]`), 'click')
    assert.ok(locked.container.textContent.includes('網頁讀不到正在播放的歌'))
  } finally { locked.unmount() }
})
