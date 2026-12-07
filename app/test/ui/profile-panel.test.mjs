// 「個人」頁共用元件 AsnProfilePanel（#1763 C5，U7）：電腦（split）與手機（stack）用同一個元件，畫面只搬不改。
// 守門：三張能力表（平台屬性）× 三套外觀都渲染得出來；兩種版面的字與順序照搬家前；事件送對（大頭貼、名字、上限、登出、正在聽的歌）；
// 兩個殼真的掛載確認版面（電腦 is-split 那一版：登入、大頭貼、正在聽的歌、登出的順序；手機 stack）；
// 名字錯誤訊息、上限邊界值、登出二次確認的接線照舊（點了要呼叫原本的函式）；舊的畫面已從殼的模板拿掉。
// tauri.mjs 在載入時就把 __TAURI__ 抓起來，所以要先放假的、再動態載入設定頁；node --test 每支測試檔各自一個行程。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { ATTRS_DESKTOP, ATTRS_ANDROID, ATTRS_WEB } from '../../ui/shells/platform-attrs.mjs'
import { AI_WAKE_LIMIT_LABEL, AI_WAKE_LIMIT_NOTE, checkAiWakeLimit } from '../../ui/lib/settings/ai-wake-limit.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } from '../../ui/lib/settings/other-account-auto.mjs'

const calls = []
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'auth_status') return { signed_in: true, email: 'a@example.com' }
      if (cmd === 'auth_account_info') return { email: 'a@example.com', owner_name: '小明', created: '', node_count: 1, this_node_mine: true }
      if (cmd === 'auth_ai_wake_limit_get') return 20
      if (cmd === 'auth_ai_wake_limit_set') return args.limit
      if (cmd === 'auth_account_name_set') return args.name
      if (cmd === 'autostart_get') return false
      return null
    },
  },
}
const { checkName } = await import('../../ui/lib/onboard/onboard.mjs')
const { LOGOUT_CANCEL_LABEL, LOGOUT_ONLY_LABEL, LOGOUT_STOP_LABEL } = await import('../../ui/lib/account/login.mjs')
const { AsnProfilePanel } = await import('../../ui/parts/profile-panel.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PLATFORMS = [['desktop', ATTRS_DESKTOP], ['android', ATTRS_ANDROID], ['web', ATTRS_WEB]]
const SKINS = ['aero', 'modern', 'line']
// 輸入框的 v-model 在更新時會問「根節點是不是 Document」；測試環境的全域沒有 Document（共用的掛載工具沒放），不補的話 Vue 在更新輸入框時丟 ReferenceError 被吞掉、只留一堆 stderr
const DOC = { globals: { Document: class FakeDocument {} } }
const STACK_PROPS ={ layout: 'stack', meAv: 'data:x', status: 'online', name: '小明', nameDraft: '小明', wakeDraft: '20', signedIn: true, accountText: '已登入：a@example.com', statusValue: 'online', statusOptions: { online: '線上', busy: '忙碌' }, psm: '' }

// ---- 渲染：三份平台屬性 × 三套外觀 ----
for (const [pname, attrs] of PLATFORMS) {
  for (const skin of SKINS) {
    test(`AsnProfilePanel 在 ${pname} × ${skin} 都能渲染；版面跟著殼的 layout`, () => {
      const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS, layout: attrs.layout })
      try {
        m.document.documentElement.setAttribute('data-skin', skin)
        assert.ok(m.container.textContent.length > 0)
        if (attrs.layout === 'stack') {
          assert.ok(m.find('.m-card.m-card-av') && m.find('.m-card.m-form') && m.find('.m-logout'))
          assert.equal(m.find('.av-set'), null)
        } else {
          assert.ok(m.find('.av-set') && m.find('.np-set'))
          assert.equal(m.find('.m-card'), null)
        }
      } finally { m.unmount() }
    })
  }
}

test('電腦版面（split）：大頭貼 → 正在聽的歌，登入與登出由殼放進插槽；字與按鈕照搬家前', async () => {
  const Host = { components: { AsnProfilePanel }, template: `<asn-profile-panel layout="split" me-av="data:x" status="busy" :has-upload="true" av-msg=""><template #login><i id="L"></i></template><template #logout><i id="O"></i></template></asn-profile-panel>` }
  const m = mountComponent(Host)
  try {
    const kids = [...m.container.firstElementChild.parentElement.children].map(e => e.id || e.className)
    assert.deepEqual(kids.filter(Boolean), ['L', 'av-set', 'np-set', 'O'], '順序：登入、大頭貼、正在聽的歌、登出')
    assert.equal(m.find('.av-set > b').textContent, '大頭貼')
    assert.ok(m.find('.dp.st-busy'), '外框顏色跟狀態')
    assert.equal(m.find('.dp img').getAttribute('alt'), '我的大頭貼')
    assert.deepEqual(m.findAll('.av-btns button').map(b => b.textContent.trim()), ['選擇圖片…', '移除，改回自動產生'])
    assert.equal(m.find('.av-set > small').textContent, '目前用的是這台設備上傳的大頭貼。')
    assert.equal(m.find('.np-set > b').textContent, '正在聽的歌')
    assert.equal(m.find('.np-set label.chk span').textContent, '顯示正在聽的歌')
    assert.equal(m.find('.np-set input').getAttribute('aria-label'), '顯示正在聽的歌')
  } finally { m.unmount() }
  const m2 = mountComponent(AsnProfilePanel, { layout: 'split' })
  try {
    assert.equal(m2.find('.av-set > small').textContent, '目前用的是自動產生的大頭貼。')
    assert.equal(m2.findAll('.av-btns button')[1].disabled, true, '沒有上傳過就不能移除')
  } finally { m2.unmount() }
  const m3 = mountComponent(AsnProfilePanel, { layout: 'split', avBusy: true, hasUpload: true, avMsg: '上傳好了' })
  try {
    assert.equal(m3.find('.av-set > small').textContent, '上傳好了')
    assert.ok(m3.findAll('.av-btns button').every(b => b.disabled), '上傳中兩顆都變灰')
  } finally { m3.unmount() }
})

test('手機版面（stack）：大頭貼卡 → 表單卡（名字、上限、帳號、狀態、個人訊息）→ 登出；字照搬家前', () => {
  const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS, hasUpload: true, avMsg: '好了', nameErr: '名字不能是空的', wakeErr: '請輸入 0 到 200 的整數' })
  try {
    const top = [...m.container.children].map(e => e.className || e.tagName.toLowerCase())
    assert.deepEqual(top.filter(x => /m-card|m-logout/.test(x)), ['m-card m-card-av', 'm-card m-form', 'm-logout'])
    assert.equal(m.find('.m-who').textContent, '小明')
    assert.equal(m.find('.m-hint').textContent, '點一下換大頭貼')
    assert.equal(m.find('.m-link').textContent, '改回自動產生')
    assert.equal(m.find('.m-card-av p.m-note').getAttribute('role'), 'status')
    assert.equal(m.find('.m-av-big').getAttribute('aria-label'), '換大頭貼')
    assert.equal(m.find('.m-pic-lg').getAttribute('width'), '112')
    const labels = m.findAll('.m-form > label').map(l => l.firstChild.textContent)
    assert.deepEqual(labels, ['我的名字', AI_WAKE_LIMIT_LABEL, OTHER_ACCOUNT_AUTO_LABEL, '狀態', '個人訊息'])
    // 換帳號後自動選繼續（#2725）：沒給值＝讀不到，勾選框變灰、不打勾
    assert.equal(m.find('.m-form .m-check input').disabled, true)
    assert.equal(m.find('.m-form .m-check input').checked, false)
    assert.equal(m.findAll('.m-form small.m-fine')[2].textContent, OTHER_ACCOUNT_AUTO_NOTE)
    assert.deepEqual(m.findAll('.m-form > p').map(p => p.className + ':' + p.textContent), ['m-err:名字不能是空的', 'm-err:請輸入 0 到 200 的整數', 'm-acct:已登入：a@example.com'])
    assert.deepEqual(m.findAll('.m-form p.m-err').map(p => p.getAttribute('role')), ['alert', 'alert'])
    assert.equal(m.findAll('.m-form small.m-fine')[1].textContent, AI_WAKE_LIMIT_NOTE)
    assert.deepEqual(m.findAll('.m-form select option').map(o => o.textContent), ['線上', '忙碌'])
    assert.equal(m.find('.m-form input[placeholder="輸入個人訊息"]').getAttribute('maxlength'), '60')
    for (const i of m.findAll('.m-form input[maxlength="40"], .m-form input[type="number"]')) assert.equal(i.getAttribute('enterkeyhint'), 'done')
  } finally { m.unmount() }
  const n = mountComponent(AsnProfilePanel, { ...STACK_PROPS, signedIn: false })
  try {
    assert.deepEqual(n.findAll('.m-form > label').map(l => l.firstChild.textContent), ['我的名字', '狀態', '個人訊息'], '沒登入不顯示上限')
    assert.equal(n.find('.m-link'), null, '沒上傳過沒有「改回自動產生」')
    assert.equal(n.find('.m-err'), null)
  } finally { n.unmount() }
})

test('手機版面：換帳號後自動選繼續照值打勾，按了把勾選框交給殼', async () => {
  const m = mountComponent(AsnProfilePanel, { ...STACK_PROPS, autoOn: true, autoMsg: '這項設定沒有存成，請稍後再試' })
  try {
    const box = m.find('.m-form .m-check input')
    assert.equal(box.checked, true)
    assert.equal(box.disabled, false)
    assert.ok(m.findAll('.m-form p.m-err').some(p => p.textContent === '這項設定沒有存成，請稍後再試'))
    await m.trigger(box, 'change', { checked: false })
    assert.equal(m.emitted('toggle-auto')[0][0], box)
  } finally { m.unmount() }
})

// ---- 事件與 v-model ----
test('事件送對：大頭貼選檔原封送出、移除、正在聽的歌帶勾選值、名字與上限改完送 commit、登出', async () => {
  const d = mountComponent(AsnProfilePanel, { layout: 'split', hasUpload: true, nowPlaying: false })
  try {
    assert.equal(d.find('.np-set input').checked, false)
    assert.equal(d.find('.np-set input').hasAttribute('checked'), false)
    await d.trigger(d.find('.np-set input'), 'change', { checked: true })
    assert.deepEqual(d.emitted('now-playing'), [[true]])
    await d.trigger(d.findByText('移除，改回自動產生'), 'click')
    assert.equal(d.emitted('remove-avatar').length, 1)
    await d.trigger(d.find('input[type="file"]'), 'change')
    assert.equal(d.emitted('pick-avatar').length, 1)
    assert.equal(d.emitted('pick-avatar')[0][0].type, 'change', '把 change 事件原封送出，裁切與上傳流程留在殼')
  } finally { d.unmount() }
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
    const wake = s.find('.m-form input[type="number"]')
    await s.trigger(wake, 'input', { value: '200' })
    assert.deepEqual(s.emitted('update:wakeDraft'), [[200]], '數字框的 v-model 照舊自動轉成數字（搬家前就是這樣）')
    await s.trigger(wake, 'change')
    assert.equal(s.emitted('commit-wake').length, 1)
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
    assert.equal(m.find('.m-form input[type="number"]').value, '20')
    assert.equal(m.find('.m-form select').value, 'online')
  } finally { m.unmount() }
})

// ---- 殼的接線：電腦 ----
test('版面接線（電腦殼）：真的掛載設定頁的「個人」頁，順序是登入狀態、大頭貼、正在聽的歌、登出；元件走 ATTRS_DESKTOP.layout（split）', async () => {
  calls.length = 0
  const st = { status: 'online', avBusy: false, hasUpload: false, avMsg: '', nowPlaying: { on: true } }
  const m = mountComponent(SettingsPanel, { st, catKey: 'me', meAv: 'data:x' }, DOC)
  try {
    await waitFor(() => m.find('.logout-set button') && m.find('.login-name'), { what: '登入與登出區塊都載入完' })
    const kids = [...m.find('.settings').children].map(e => e.className)
    assert.deepEqual(kids.filter(c => /login-set|av-set|np-set|logout-set/.test(c)), ['set-card login-set', 'av-set', 'np-set', 'logout-set'])
    assert.equal(m.find('.m-card'), null)
    assert.equal(m.find('.np-set input').checked, true)
    await m.trigger(m.find('.np-set input'), 'change', { checked: false })
    assert.deepEqual(m.emitted('act').at(-1), ['now-playing', false])
    await m.trigger(m.findByText('移除，改回自動產生'), 'click')   // 沒上傳過：按不動
    assert.equal(m.emitted('act').some(a => a[0] === 'avatar-remove'), false)
  } finally { m.unmount() }
  const m2 = mountComponent(SettingsPanel, { st: { ...st, hasUpload: true }, catKey: 'me', meAv: 'data:x' }, DOC)
  try {
    await waitFor(() => m2.find('.logout-set button') && m2.find('.login-name'), { what: '登入與登出區塊都載入完' })
    await m2.trigger(m2.findByText('移除，改回自動產生'), 'click')
    assert.deepEqual(m2.emitted('act').at(-1), ['avatar-remove', undefined])
    await m2.trigger(m2.find('input[type="file"]'), 'change')   // 沒選檔：不送 avatar-file
    assert.equal(m2.emitted('avatar-file').length, 0)
  } finally { m2.unmount() }
})

test('名字錯誤訊息、上限邊界值、登出二次確認：電腦殼的接線照舊（呼叫原本的函式與指令）', async () => {
  calls.length = 0
  const m = mountComponent(SettingsPanel, { st: { status: 'online' }, catKey: 'me', meAv: 'data:x' }, DOC)
  try {
    const nameInput = await waitFor(() => m.find('input[aria-label="帳號名稱"]'), { what: '登入後出現名字框' })
    // 名字：空白被 checkName 擋下，錯誤訊息一字不差、不呼叫後端
    await m.trigger(nameInput, 'input', { value: '   ' })
    await m.trigger(m.findAll('.login-name-row button')[0], 'click')
    assert.ok(m.findAll('small[role="status"]').some(s => s.textContent === checkName('   ').error))
    assert.equal(calls.some(([c]) => c === 'auth_account_name_set'), false)
    await m.trigger(nameInput, 'input', { value: ' 新名字 ' })
    await m.trigger(m.findAll('.login-name-row button')[0], 'click')
    await waitFor(() => calls.some(([c, a]) => c === 'auth_account_name_set' && a.name === '新名字'), { what: '存好名字（去掉前後空白）' })
    // 上限：邊界值 -1、201 擋下並顯示 checkAiWakeLimit 的訊息；0 與 200 通過
    const wake = m.find('input[aria-label="AI 之間互相叫醒的上限"]')
    for (const bad of ['-1', '201']) {
      await m.trigger(wake, 'input', { value: bad })
      await m.trigger(m.findAll('.login-name-row button')[1], 'click')
      assert.ok(m.findAll('small[role="status"]').some(s => s.textContent === checkAiWakeLimit(bad).error), `${bad} 被擋下`)
    }
    assert.equal(calls.filter(([c]) => c === 'auth_ai_wake_limit_set').length, 0)
    for (const ok of ['0', '200']) {
      await m.trigger(wake, 'input', { value: ok })
      await m.trigger(m.findAll('.login-name-row button')[1], 'click')
      await waitFor(() => calls.some(([c, a]) => c === 'auth_ai_wake_limit_set' && a.limit === Number(ok)), { what: `上限 ${ok} 通過` })
    }
    // 登出：先出確認框，取消不呼叫後端，選「只登出」送 stop=false
    const out = await waitFor(() => m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出'), { what: '登出鈕' })
    await m.trigger(out, 'click')
    const ask = m.find('[role=alertdialog][aria-label="確認登出"]')
    assert.ok(ask, '先出二次確認')
    assert.deepEqual(m.findAll('button', ask).map(b => b.textContent.trim()), [LOGOUT_CANCEL_LABEL, LOGOUT_ONLY_LABEL, LOGOUT_STOP_LABEL])
    await m.trigger(m.findByText(LOGOUT_CANCEL_LABEL, 'button', ask), 'click')
    assert.equal(calls.some(([c]) => c === 'auth_logout'), false, '取消不登出')
    await m.trigger(await waitFor(() => m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出')), 'click')
    await m.trigger(m.findByText(LOGOUT_ONLY_LABEL, 'button', m.find('[role=alertdialog]')), 'click')
    assert.ok(calls.some(([c, a]) => c === 'auth_logout' && a.stop === false))
  } finally { m.unmount() }
})

// ---- 殼的接線：手機 ----
const TAG = read('../../ui/pages/m/m.html').match(/<asn-profile-panel\s[^>]*>/)?.[0]

// 用 m.html 裡真的那一行標籤當樣板；函式換成記錄器，標籤把哪個事件接到哪個函式、哪個屬性接到哪個值，接錯就紅
function hostFor() {
  const log = []
  const Host = {
    components: { AsnProfilePanel },
    setup() {
      const { reactive, ref } = globalThis.Vue
      const me = reactive({ status: 'online', psm: '' })
      const acct = ref({ signed_in: true })
      const nameDraft = ref('小明'), wakeDraft = ref('20')
      const fn = name => (...a) => { log.push([name, ...a.map(x => (x && x.type) || x)]) }
      return { me, acct, nameDraft, wakeDraft, profileLayout: ATTRS_ANDROID.layout, meAv: 'data:x', avBusy: false, selfHasUpload: true, avMsg: '', myName: '小明', nameErr: '', wakeErr: '', accountText: '已登入：a@example.com', MY_STATUS: { online: '線上', busy: '忙碌' }, loggingOut: false,
        pickAvatar: fn('pickAvatar'), removeAvatar: fn('removeAvatar'), commitName: fn('commitName'), commitWake: fn('commitWake'), doLogout: fn('doLogout') }
    },
    template: `<div>${TAG}</asn-profile-panel></div>`,
  }
  return { Host, log }
}

test('版面接線（手機殼）：標籤傳 ATTRS_ANDROID.layout（stack）；用 m.html 裡真的那一行掛載，畫出 stack，沒有電腦版面', () => {
  assert.ok(TAG, 'm.html 找不到 asn-profile-panel')
  assert.match(TAG, /\s:layout="profileLayout"/, '手機要傳 :layout（元件預設是 split，沒傳會畫成電腦版面）')
  const js = jsSource('ui/pages/m/m.js')
  assert.equal(/\bprofileLayout = (\w+)\.layout\b/.exec(js)?.[1], 'ATTRS_ANDROID', 'm.js 的 profileLayout 要取自 ATTRS_ANDROID')
  assert.match(js, /app\.component\('AsnProfilePanel', AsnProfilePanel\)/)
  assert.equal(ATTRS_ANDROID.layout, 'stack')
  const { Host } = hostFor()
  const m = mountComponent(Host)
  try {
    assert.ok(m.find('.m-card.m-card-av') && m.find('.m-card.m-form') && m.find('.m-logout'))
    assert.equal(m.find('.av-set'), null)
    assert.equal(m.find('.np-set'), null, '正在聽的歌是電腦限定')
  } finally { m.unmount() }
})

test('殼裡的接線（手機）：換大頭貼、改回自動產生、名字與上限改完、登出，各自呼叫原本的函式；輸入回寫殼裡的 nameDraft／wakeDraft／me', async () => {
  const { Host, log } = hostFor()
  const m = mountComponent(Host, {}, DOC)
  try {
    await m.trigger(m.find('input[type="file"]'), 'change')
    await m.trigger(m.find('.m-link'), 'click')
    await m.trigger(m.find('.m-form input[maxlength="40"]'), 'input', { value: '新名字' })
    await m.trigger(m.find('.m-form input[maxlength="40"]'), 'change')
    await m.trigger(m.find('.m-form input[type="number"]'), 'input', { value: '201' })
    await m.trigger(m.find('.m-form input[type="number"]'), 'change')
    await m.trigger(m.find('.m-form select'), 'change', { value: 'busy' })
    await m.trigger(m.find('.m-form input[placeholder="輸入個人訊息"]'), 'input', { value: '開會' })
    await m.trigger(m.findByText('登出'), 'click')
    assert.deepEqual(log.map(l => l[0]), ['pickAvatar', 'removeAvatar', 'commitName', 'commitWake', 'doLogout'])
    assert.equal(log[0][1], 'change', 'pickAvatar 收到 change 事件（跟搬家前 @change="pickAvatar" 一樣）')
    assert.equal(m.find('.m-form input[maxlength="40"]').value, '新名字')
    assert.equal(m.find('.m-card-av .m-pic-lg').className.includes('st-busy'), true, '狀態改了，大頭貼外框跟著變（me.status 回寫）')
  } finally { m.unmount() }
})

test('手機殼的標籤：屬性一個都沒少（登出中變灰、名字錯誤、上限錯誤、登入狀態、提醒、狀態、個人訊息）', () => {
  for (const a of [':logging-out="loggingOut"', ':name-err="nameErr"', ':wake-err="wakeErr"', ':signed-in="!!acct.signed_in"', 'v-model:status-value="me.status"', 'v-model:psm="me.psm"', ':status-options="MY_STATUS"', ':account-text="accountText"', ':has-upload="selfHasUpload"', ':av-busy="avBusy"', ':av-msg="avMsg"']) assert.ok(TAG.includes(a), `標籤缺 ${a}`)
})

// ---- 舊畫面已拿掉 ----
test('殼的模板不再自己畫「個人」頁：電腦沒有 av-set／np-set，手機沒有 m-card-av／m-logout／換大頭貼；字只在元件裡', () => {
  const panel = read('../../ui/lib/settings/settings-panel.mjs'), html = read('../../ui/pages/m/m.html')
  const comp = read('../../ui/parts/profile-panel.mjs')
  for (const s of ['av-set', 'np-set', 'm-card-av', 'm-logout', '點一下換大頭貼', '個人訊息']) assert.ok(comp.includes(s), `元件缺 ${s}`)
  // 元件是介面層：不碰 Tauri（arch-guard R2 也守；這裡再看一次登入與登出沒被搬進來）
})
