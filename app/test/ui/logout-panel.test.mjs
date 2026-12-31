import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const calls = []
let signedIn = true
let release = null
let open = null
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'auth_status') return { signed_in: signedIn }
      if (cmd === 'logout_partners') { if (open instanceof Error) throw open; return open }
      if (cmd === 'auth_logout') return new Promise((resolve) => { release = resolve })
      return null
    },
  },
}
const { LogoutPanel } = await import('../../ui/lib/account/login-panel.mjs')
const { LOGOUT_CANCEL_LABEL, LOGOUT_DONE_TEXT } = await import('../../ui/lib/account/login.mjs')

const withPanel = async (fn, { in: inState = true, partners = null } = {}) => {
  calls.length = 0; release = null; signedIn = inState; open = partners
  const m = mountComponent(LogoutPanel)
  try { return await fn(m) } finally { release?.(null); m.unmount() }
}
const logoutBtn = (m) => m.findAll('.logout-set button').find((b) => b.textContent.trim() === '登出') ?? null
const askBox = m => m.find('[role=alertdialog][aria-label="確認登出"]')
const openAsk = async m => { await m.trigger(await waitFor(() => logoutBtn(m)), 'click'); return askBox(m) }
const pressLogout = m => m.trigger(m.findByText('登出', 'button', askBox(m)), 'click')
const closeSwitch = m => m.find('.logout-ask [role=switch]')
const untick = m => m.trigger(closeSwitch(m), 'click')
const logoutCalls = () => calls.filter(([c]) => c === 'auth_logout')

test('已登入：渲染出一顆「登出」鈕，是危險（紅）鈕、可以按', async () => {
  await withPanel(async (m) => {
    const btn = await waitFor(() => logoutBtn(m), { what: '登出鈕出現' })
    assert.ok(btn.classList.contains('st-danger'), '危險鈕（紅）')
    assert.equal(btn.disabled, false, '閒置時可以按')
    assertNoEl(m, '[role=alertdialog]', '還沒按之前沒有確認框')
  })
})

test('按「登出」先出確認框（「關掉 AI 夥伴」開著、取消、登出），不直接登出；取消不呼叫後端', async () => {
  await withPanel(async (m) => {
    const ask = await openAsk(m)
    assert.ok(ask, '出現確認登出框')
    assert.equal(closeSwitch(m).getAttribute('aria-checked'), 'true', '預設開著')
    assert.equal(closeSwitch(m).textContent.trim(), '關掉 AI 夥伴')
    assert.equal(closeSwitch(m).getAttribute('aria-label'), '關掉 AI 夥伴')
    assert.deepEqual(m.findAll('button', ask).map((b) => b.textContent.trim()), ['關掉 AI 夥伴', LOGOUT_CANCEL_LABEL, '登出'])
    assert.equal(logoutCalls().length, 0, '還沒選之前不登出')
    await m.trigger(m.findByText(LOGOUT_CANCEL_LABEL, 'button', ask), 'click')
    assertNoEl(m, '[role=alertdialog]', '取消後框收起來')
    assert.ok(logoutBtn(m), '取消後登出鈕回來')
    assert.equal(logoutCalls().length, 0, '取消沒有呼叫後端')
  })
})

test('#9045 登出前寫明開著幾位、幾位在做事、哪幾位要自己喚醒、哪幾位不會關；關掉就不講會中斷', async () => {
  await withPanel(async (m) => {
    const ask = await openAsk(m)
    await waitFor(() => ask.textContent.includes('現在開著 3 位，1 位正在做事，做到一半的會中斷。'), { what: '人數' })
    for (const say of ['其中 1 位是 pi，下次要自己喚醒。', '另外 2 位是你自己在終端機開的，不會關。', '信會留著', '接回同一段對話']) assert.ok(ask.textContent.includes(say), say)
    await untick(m)
    assert.ok(ask.textContent.includes('夥伴繼續工作'))
    assert.doesNotMatch(ask.textContent, /中斷|信會留著|開著/)
  }, { partners: { open: 3, busy: 1, pi: 1, outside: 2 } })
  for (const open of [0, 2]) {
    await withPanel(async (m) => {
      const ask = await openAsk(m)
      await waitFor(() => ask.textContent.includes('終端裡還開著 1 位其他 AI（像 Grok、Codex），會一起關。看不出有沒有在做事，下次要自己再開。'), { what: '終端裡的 Grok、Codex' })
      assert.equal(ask.textContent.includes('現在沒有夥伴開著。'), false)
      assert.equal(ask.textContent.includes('現在開著 2 位，都閒著。'), open === 2)
    }, { partners: { open, busy: 0, pi: 0, outside: 0, other: 1 } })
  }
  await withPanel(async (m) => {
    const ask = await openAsk(m)
    await waitFor(() => ask.textContent.includes('現在沒有夥伴開著。'), { what: '沒有人開著' })
  }, { partners: { open: 0, busy: 0, pi: 0, outside: 0 } })
  await withPanel(async (m) => {
    const ask = await openAsk(m)
    await waitFor(() => ask.textContent.includes('讀不到現在開著幾位。'), { what: '讀不到要講' })
    assert.equal(m.findByText('登出', 'button', ask).disabled, false, '讀不到人數不擋登出，後端會再查')
  }, { partners: new Error('壞了') })
})

test('#9045 開著：先說正在關，送 closePartners=true，做完說夥伴都關了', async () => {
  await withPanel(async (m) => {
    await openAsk(m)
    await pressLogout(m)
    assert.deepEqual(logoutCalls(), [['auth_logout', { closePartners: true }]])
    assert.ok(m.container.textContent.includes('正在關掉夥伴…'))
    const busyBtn = await waitFor(() => logoutBtn(m), { what: '忙的時候登出鈕回來（灰的）' })
    assert.equal(busyBtn.disabled, true, '忙的時候登出鈕變灰')
    await m.trigger(busyBtn, 'click')
    assertNoEl(m, '[role=alertdialog]', '灰的鈕按下去不會又開確認框')
    release(null)
    await waitFor(() => m.container.textContent.includes('夥伴都關了'), { what: '做完的說明' })
    assert.equal(logoutBtn(m).disabled, false, '做完後恢復可按')
  })
})

test('#9045 關不掉：原因留在畫面上，登出鈕還在，再按一次開關又是開著', async () => {
  await withPanel(async (m) => {
    await openAsk(m)
    await untick(m)
    await m.trigger(m.findByText(LOGOUT_CANCEL_LABEL, 'button', askBox(m)), 'click')
    await openAsk(m)
    assert.equal(closeSwitch(m).getAttribute('aria-checked'), 'true')
    await pressLogout(m)
    release(Promise.reject(new Error('「甲」關不掉，所以還沒有登出。')))
    await waitFor(() => m.container.textContent.includes('「甲」關不掉，所以還沒有登出。'), { what: '原因' })
    assert.equal(logoutBtn(m).disabled, false)
    assert.doesNotMatch(m.container.textContent, /正在關掉夥伴|已登出/)
  })
})

test('關掉開關：送 closePartners=false，說已登出、照常收發信', async () => {
  await withPanel(async (m) => {
    await openAsk(m)
    await untick(m)
    await pressLogout(m)
    assert.deepEqual(logoutCalls(), [['auth_logout', { closePartners: false }]])
    release(null)
    await waitFor(() => m.container.textContent.includes(LOGOUT_DONE_TEXT), { what: '顯示已登出的說明' })
  })
})

test('沒登入、也沒有訊息：整塊登出區都不出現（沒有登出鈕）', async () => {
  await withPanel(async (m) => {
    await waitFor(() => calls.some(([c]) => c === 'auth_status'), { what: '查過登入狀態' })
    await new Promise((r) => setTimeout(r, 30))   // 讓 refresh 的非同步更新跑完，確認「查完了還是沒登入」才算數
    await m.nextTick()
    assertNoEl(m, '.logout-set')
    assert.ok(logoutBtn(m) === null, '沒有登出鈕')
  }, { in: false })
})

test('#7745 登出後在同一頁再登入：「已登出，正在回到登入畫面…」收起來，登出鈕還在', async () => {
  calls.length = 0; release = null; signedIn = true
  let live
  const m = mountComponent(LogoutPanel, Vue => (live = Vue.reactive({ account: true })))
  try {
    await m.trigger(await waitFor(() => logoutBtn(m)), 'click')
    await untick(m)
    await pressLogout(m)
    signedIn = false; release(null); live.account = false
    await waitFor(() => m.container.textContent.includes(LOGOUT_DONE_TEXT) && logoutBtn(m) === null, { what: '登出後只留說明' })
    signedIn = true; live.account = true
    await waitFor(() => logoutBtn(m), { what: '再登入後登出鈕回來' })
    assert.equal(m.container.textContent.includes(LOGOUT_DONE_TEXT), false)
  } finally { release?.(null); m.unmount() }
})
