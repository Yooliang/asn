import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const calls = []
const DEFAULTS = Object.freeze({ signedIn: true, email: 'me@example.com', ownerName: '小明', failName: false, mine: true, restartFail: '', failInfo: false, infoGate: null })
const backend = { ...DEFAULTS }
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'auth_status') return { signed_in: backend.signedIn, email: backend.email }
      if (cmd === 'auth_account_info') { await backend.infoGate; if (backend.failInfo) throw new Error('連線逾時'); return { email: backend.email, owner_name: backend.ownerName, node_count: 2, this_node_mine: backend.mine } }
      if (cmd === 'auth_login') { backend.signedIn = true; backend.email = 'me@example.com'; return null }
      if (cmd === 'auth_bind') return backend.restartFail ? { restart_failed: backend.restartFail } : { state: 'bound' }
      if (cmd === 'auth_account_name_set') { if (backend.failName) throw new Error('連線逾時'); return args.name.trim() }
      if (cmd === 'autostart_get') return false
      if (cmd === 'auth_logout') { backend.signedIn = false; backend.email = ''; return null }
      return null
    },
  },
}
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { NarrowProfile } = await import('../../ui/lib/roster/narrow-profile.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')
const { PENDING_HINT } = await import('../../ui/lib/account/login.mjs')

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ST = { avSelf: 'self', status: 'busy', psm: '寫報告', hasUpload: false, avBusy: false, avMsg: '', nowPlaying: { on: false } }
const count = cmd => calls.filter(c => c[0] === cmd).length
const reset = (o = {}) => { calls.length = 0; Object.assign(backend, DEFAULTS, o) }
const page = async (over, fn) => {
  reset(over)
  const m = mountComponent(NarrowProfile, { api: authApi, st: ST, meAv: '' })
  try { await fn(m) } finally { m.unmount() }
}
const shows = (m, text) => waitFor(() => m.container.textContent.includes(text), { what: text })
const logoutNow = async m => {
  await m.trigger(await waitFor(() => [...m.container.querySelectorAll('.m-logout button')].find(b => b.textContent.trim() === '登出'), { what: '登出鈕' }), 'click')
  await m.trigger(m.findAll('[role=alertdialog] button').find(b => b.textContent.trim() === '登出'), 'click')
}
const field = (m, label) => m.findAll('label').find(l => l.textContent.trim().startsWith(label))?.querySelector('input, select') ?? null
const withPage = async (fn, { st = ST, signedIn } = {}) => {
  reset(signedIn === undefined ? {} : { signedIn })
  const m = mountComponent(NarrowProfile, { api: authApi, st, meAv: '' })
  try { await waitFor(() => count('auth_status') > 0,{ what: '讀到登入狀態' }); await new Promise(r => setTimeout(r, 20)); return await fn(m) } finally { m.unmount() }
}

test('窄版個人頁：畫出手機的版面（大頭貼卡、頭像風格列、表單卡），不是電腦的登入卡與大頭貼區', async () => {
  await withPage(async m => {
    for (const sel of ['.m-card-av', '.avs-rows', '.m-card.m-form']) assert.ok(m.find(sel), sel)
    for (const sel of ['.av-set', '.np-set', '.login-set']) assert.ok(m.find(sel) === null, `不該出現 ${sel}`)
    assert.ok(m.container.textContent.includes('已登入：me@example.com'))
    assert.equal(field(m, '我的名字').value, '小明')
    assert.equal(field(m, '個人訊息').value, '寫報告')
    assert.equal(field(m, '狀態').value, 'busy')
  })
})

test('窄版個人頁：這台有沒有綁到帳號，跟寬版講同一句', async () => {
  await page({}, m => shows(m, '這台電腦已連到你的帳號，帳號底下共有 2 台電腦。'))
  await page({ mine: false }, m => shows(m, PENDING_HINT))
})

test('窄版個人頁：登入成功但沒能自動重新開啟，那句提示在登入卡收起後還在', async () => {
  const restartFail = '沒能自動重新啟動，請自己重新開啟 ASN'
  await page({ signedIn: false, email: '', mine: false, restartFail }, async m => {
    await m.trigger(await waitFor(() => m.find('.login-set button'), { what: '登入鈕' }), 'click')
    await shows(m, '已登入：me@example.com')
    await shows(m, restartFail)
    assert.ok(m.find('.login-set') === null)
  })
})

test('窄版個人頁：讀不到帳號資料要講出來，不是無聲', async () => {
  await page({ failInfo: true }, async m => {
    const line = await waitFor(() => m.find('.asn-status.k-unreadable'), { what: '讀取失敗那句' })
    assert.ok(line.textContent.trim().length > 0)
  })
})

test('窄版個人頁：預設不畫「正在聽的歌」（只有電腦與網頁的設定頁開那一列）', async () => {
  await withPage(async m => {
    assert.ok(!m.container.textContent.includes('正在聽的歌'))
    assert.ok(!m.container.textContent.includes('顯示正在聽的歌'))
  })
})

test('窄版個人頁：改名字，離開欄位就存後台，存好的名字回到欄位', async () => {
  await withPage(async m => {
    const input = field(m, '我的名字')
    input.value = '小華'
    await m.trigger(input, 'input')
    await m.trigger(input, 'change')
    await waitFor(() => count('auth_account_name_set') === 1, { what: '存名字' })
    assert.deepEqual(calls.find(c => c[0] === 'auth_account_name_set')[1], { name: '小華' })
    assert.equal(field(m, '我的名字').value, '小華')
    assert.ok(m.find('.asn-status.k-fail') === null)
  })
})

test('窄版個人頁：改名字失敗就留著打的字，欄位下方顯示白話錯誤和「再存一次」，不是無聲', async () => {
  reset({ failName: true })
  await withPage(async m => {
    backend.failName = true
    const input = field(m, '我的名字')
    input.value = '小華'
    await m.trigger(input, 'input')
    await m.trigger(input, 'change')
    const err = await waitFor(() => m.find('.asn-status.k-fail'), { what: '名字錯誤訊息' })
    assert.ok(err.textContent.trim().length > 0)
    assert.equal(field(m, '我的名字').value, '小華')
    assert.ok(m.findByText('再存一次'))
  })
})

test('窄版個人頁：叫醒上限已拿掉（#3539），已登入也沒有數字框、不讀也不存', async () => {
  await withPage(async m => {
    assert.equal(m.findAll('input[type="number"]').length, 0, '沒有叫醒上限的數字框')
    assert.ok(!m.container.textContent.includes('叫醒'), '畫面上沒有叫醒上限的字')
    assert.equal(count('auth_ai_wake_limit_get') + count('auth_ai_wake_limit_set'), 0)
  })
})

test('窄版個人頁：狀態與個人訊息改了就送出事件，現值由外面（設定快照）決定', async () => {
  await withPage(async m => {
    m.clearEmitted()
    const sel = field(m, '狀態')
    sel.value = 'away'
    await m.trigger(sel, 'change')
    assert.deepEqual(m.emitted('status'), [['away']])
    const psm = field(m, '個人訊息')
    psm.value = '午休'
    await m.trigger(psm, 'input')
    assert.deepEqual(m.emitted('psm'), [['午休']])
  })
})

test('窄版個人頁：頭像動作送出事件（選檔、改回自動、開頭像風格），不自己處理', async () => {
  await withPage(async m => {
    m.clearEmitted()
    await m.trigger(m.find('.avs-row'), 'click')
    assert.equal(m.emitted('open-avatar-style').length, 1)
  }, { st: { ...ST, hasUpload: true } })
  await withPage(async m => {
    m.clearEmitted()
    await m.trigger(m.findAll('button').find(b => b.textContent.includes('改回自動產生')), 'click')
    assert.equal(m.emitted('remove-avatar').length, 1)
  }, { st: { ...ST, hasUpload: true } })
})

test('窄版個人頁：已登入就有登出，按了先問（要不要關夥伴、取消、登出），不直接登出', async () => {
  await withPage(async m => {
    const box = m.find('.m-logout')
    assert.ok(box, '登出放在頁面最下面的 m-logout')
    const ask = [...box.querySelectorAll('button')].find(b => b.textContent.trim() === '登出')
    assert.ok(ask)
    await m.trigger(ask, 'click')
    assert.ok(m.find('[role=alertdialog]'), '先出確認框')
    assert.equal(count('auth_logout'), 0, '還沒選之前不登出')
  })
})

test('#3186 窄版個人頁的登出：送出登出之前，先叫清單頁給的解除登記', async () => {
  const order = []
  const releasePush = async () => { order.push(`解除登記（auth_logout ${count('auth_logout') ? '已送' : '未送'}）`) }
  await withPage(async m => {
    await logoutNow(m)
    await waitFor(() => count('auth_logout') > 0, { what: '送出登出' })
    assert.deepEqual(order, ['解除登記（auth_logout 未送）'])
  }, { st: { ...ST, releasePush } })
})

test('#7745 在這一頁登入好，最下面的「登出」馬上出現，不用離開再進來', async () => {
  await page({ signedIn: false, email: '' }, async m => {
    const google = await waitFor(() => m.findAll('button').find(b => b.textContent.trim() === '用 Google 登入'), { what: '登入鈕' })
    await m.trigger(google, 'click')
    await shows(m, '已登入：me@example.com')
    await waitFor(() => [...m.container.querySelectorAll('.m-logout button')].find(b => b.textContent.trim() === '登出'), { what: '登出鈕' })
  })
})

test('窄版個人頁：登出之後，名字欄與頁首不再是上一個帳號的名字', async () => {
  await withPage(async m => {
    await waitFor(() => field(m, '我的名字').value === '小明', { what: '登出前是帳號名稱' })
    await logoutNow(m)
    await waitFor(() => m.find('.login-set'), { what: '登出後出現登入卡' })
    assert.equal(field(m, '我的名字').value, '我')
    assert.ok(!m.find('.m-card-av').textContent.includes('小明'), '頁首不留上一個帳號的名字')
  })
})

test('窄版個人頁：登出後才回來的舊帳號名稱不套上去', async () => {
  reset()
  let answer
  const api = {
    status: async () => ({ signed_in: backend.signedIn, email: backend.email }),
    accountInfo: () => new Promise(r => { answer = r }),
    setAccountName: async n => n,
  }
  const m = mountComponent(NarrowProfile, { api, st: ST, meAv: '' })
  try {
    await waitFor(() => answer, { what: '帳號名稱查詢送出' })
    await logoutNow(m)
    await waitFor(() => m.find('.login-set'), { what: '登出後出現登入卡' })
    answer({ owner_name: '小明' })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(field(m, '我的名字').value, '我')
  } finally { m.unmount() }
})

test('窄版個人頁：還沒登入就放登入卡（電腦原本的登入元件），不放登出', async () => {
  await withPage(async m => {
    assert.ok(m.find('.login-set'), '有登入卡')
    assert.ok(m.container.textContent.includes('尚未登入'))
    assert.ok([...m.container.querySelectorAll('.m-logout button')].length === 0, '沒登入沒有登出鈕')
  }, { signedIn: false })
})

test('窄版個人頁：讀不到登入狀態時寫白話原因，不假裝「尚未登入」', async () => {
  reset()
  const old = globalThis.__TAURI__.core.invoke
  globalThis.__TAURI__.core.invoke = async (cmd, args) => { if (cmd === 'auth_status') throw new Error('讀不到'); return old(cmd, args) }
  const m = mountComponent(NarrowProfile, { api: authApi, st: ST, meAv: '' })
  try {
    await waitFor(() => m.container.textContent.includes('讀不到') || !m.container.textContent.includes('尚未登入'), { what: '錯誤取代狀態' })
    assert.ok(!m.container.textContent.includes('尚未登入'))
    assert.ok(m.find('.login-set') === null, '狀態不明時不放登入卡')
  } finally { m.unmount(); globalThis.__TAURI__.core.invoke = old }
})

test('設定面板：寬版與窄版的「個人」頁是同一份畫面（窄版個人頁），沒有舊的電腦版大頭貼區與歌開關', async () => {
  reset()
  const narrow = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: '', layout: 'stack', profileApi: authApi })
  const wide = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: '', profileApi: authApi })
  try {
    await waitFor(() => narrow.find('.m-card-av') && wide.find('.m-card-av'), { what: '兩版個人頁' })
    for (const m of [narrow, wide]) for (const sel of ['.av-set', '.np-set']) assert.ok(m.find(sel) === null, `不該出現 ${sel}`)
    const shape = m => m.container.innerHTML.replace(/<!--[^>]*-->/g, '')
    assert.equal(shape(wide), shape(narrow))
  } finally { narrow.unmount(); wide.unmount() }
})

test('設定面板：窄版個人頁的事件接成 act（狀態、個人訊息、改回自動、頭像風格）', async () => {
  reset()
  const m = mountComponent(SettingsPanel, { st: { ...ST, hasUpload: true }, catKey: 'me', meAv: '', layout: 'stack', profileApi: authApi })
  try {
    await waitFor(() => m.find('.m-card-av'), { what: '窄版個人頁' })
    await new Promise(r => setTimeout(r, 20))
    m.clearEmitted()
    const sel = field(m, '狀態')
    sel.value = 'away'
    await m.trigger(sel, 'change')
    const psm = field(m, '個人訊息')
    psm.value = '午休'
    await m.trigger(psm, 'input')
    await m.trigger(m.findAll('button').find(b => b.textContent.includes('改回自動產生')), 'click')
    await m.trigger(m.find('.avs-row'), 'click')
    assert.deepEqual(m.emitted('act'), [['me-status', 'away'], ['me-psm', '午休'], ['avatar-remove', undefined], ['open-setting', 'me:avatar-style']])
  } finally { m.unmount() }
})

test('窄版個人頁只走外殼交進來的帳號指令，元件自己不連後台', async () => {
  reset()
  const seen = []
  const api = {
    status: async () => { seen.push('status'); return { signed_in: true, email: 'shell@example.com' } },
    accountInfo: async () => { seen.push('accountInfo'); return { owner_name: '外殼給的名字' } },
    setAccountName: async name => name,
  }
  const m = mountComponent(NarrowProfile, { api, st: ST, meAv: '' })
  try {
    await waitFor(() => field(m, '我的名字')?.value === '外殼給的名字', { what: '名字來自外殼的指令' })
    assert.ok(m.container.textContent.includes('已登入：shell@example.com'))
    assert.deepEqual(seen, ['status', 'accountInfo'])
    assert.equal(count('auth_account_info'), 0)
  } finally { m.unmount() }
})

test('窄版個人頁：登入狀態還沒讀到時不放登入卡、不寫「尚未登入」', async () => {
  reset()
  const api = { status: () => new Promise(() => {}), accountInfo: async () => null, setAccountName: async n => n }
  const m = mountComponent(NarrowProfile, { api, st: ST, meAv: '' })
  try {
    await new Promise(r => setTimeout(r, 20))
    assert.ok(m.find('.login-set') === null, '狀態未知時不放登入卡')
    assert.ok(!m.container.textContent.includes('尚未登入'))
    assert.ok(m.container.textContent.includes('讀取中…'))
  } finally { m.unmount() }
})

test('名單頁接得住新指令：me-status 只收有的狀態、me-psm 最長 60 字，設定快照帶 psm', () => {
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /case 'me-status': if \(Object\.hasOwn\(MY_STATUS_OPTIONS, value\)\) me\.status = value; break/)
  assert.match(js, /case 'me-psm': me\.psm = typeof value === 'string' \? value\.slice\(0, 60\) : me\.psm; break/)
  assert.match(js, /status: me\.status, psm: me\.psm,/)
})

test('個人頁：名字打到一半，帳號資料才讀回來，打的字還在、存的是打的那個', async () => {
  let open
  await page({ infoGate: new Promise(r => { open = r }) }, async m => {
    await shows(m, '已登入：me@example.com')
    const input = field(m, '我的名字')
    input.value = '小華'
    await m.trigger(input, 'input')
    open()
    await shows(m, '共有 2 台電腦')
    assert.equal(field(m, '我的名字').value, '小華')
    await m.trigger(input, 'change')
    await waitFor(() => count('auth_account_name_set') === 1, { what: '送出改名' })
    assert.deepEqual(calls.find(c => c[0] === 'auth_account_name_set')[1], { name: '小華' })
  })
})

test('個人頁：沒動過名字，帳號資料讀回來就換成帳號的名字', async () => {
  let open
  await page({ infoGate: new Promise(r => { open = r }) }, async m => {
    await shows(m, '已登入：me@example.com')
    assert.equal(field(m, '我的名字').value, 'me')
    open()
    await waitFor(() => field(m, '我的名字').value === '小明', { what: '換成帳號的名字' })
  })
})
