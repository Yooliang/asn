import test from 'node:test'
import assert from 'node:assert/strict'
import { mountWebLogin } from '../../ui/pages/list/web-login-mount.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }

async function gate(pin, answer = async () => null) {
  const env = mountComponent({ render: () => null }), doc = env.document, asked = []
  doc.body.innerHTML = '<div id="app" class="win" v-cloak></div>'
  const say = name => async v => { asked.push([name, v]); return answer(name, v) }
  const app = await mountWebLogin({ vue: env.Vue, auth: { status: async () => ({ notice: '', failure: '', pin }), login: say('login'), logout: say('logout') }, pins: { save: say('save'), open: say('open'), forgot: say('forgot') } })
  await settle()
  const g = {
    asked, text: () => doc.querySelector('#web-login').textContent.replace(/\s+/g, ' '),
    boxes: () => [...doc.querySelectorAll('#web-login input')], buttons: () => [...doc.querySelectorAll('#web-login button')],
    type: async (i, v) => { const el = g.boxes()[i]; el.value = v; el.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); await settle() },
    click: async label => { g.buttons().find(b => b.textContent.trim() === label).click(); await settle() },
    close: () => { app.unmount(); env.unmount() },
  }
  return g
}

test('#7891 鎖住：打滿 6 位就送出，不用按鈕；輸錯清掉並說還剩幾次；沒有 Google 登入鈕', async () => {
  const g = await gate({ kind: 'enter', seconds: 0 }, async () => ({ text: 'PIN 不對，還可以試 4 次' }))
  try {
    assert.match(g.text(), /畫面已鎖住/); assert.doesNotMatch(g.text(), /Google/); assert.equal(g.boxes().length, 1)
    await g.type(0, '48291'); assert.deepEqual(g.asked, [])
    await g.type(0, '482913'); assert.deepEqual(g.asked, [['open', '482913']])
    assert.match(g.text(), /還可以試 4 次/); assert.equal(g.boxes()[0].value, '')
    assert.ok(g.text().indexOf('還可以試 4 次') < g.text().indexOf('解鎖'), '原因寫在輸入框上面，手機鍵盤蓋不到')
  } finally { g.close() }
})

test('#7891 建立：兩次一樣才送，不一樣重打；中間的字母與空白不收', async () => {
  const g = await gate({ kind: 'create', seconds: 0 })
  try {
    assert.match(g.text(), /建立 PIN/); assert.equal(g.boxes().length, 2)
    await g.type(0, '48a2'); assert.equal(g.boxes()[0].value, '482')
    await g.type(0, '482913'); await g.type(1, '482914'); await g.click('建立'); assert.deepEqual(g.asked, []); assert.match(g.text(), /不一樣/)
    await g.type(0, '482913'); await g.type(1, '482913'); await g.click('建立'); assert.deepEqual(g.asked, [['save', '482913']])
  } finally { g.close() }
})

test('#7891 錯太多次：說要等幾分鐘，等的時候不能打；別的瀏覽器已經建好就改成輸入', async () => {
  const g = await gate({ kind: 'wait', seconds: 900 })
  try { assert.match(g.text(), /15 分鐘/); assert.equal(g.boxes()[0].disabled, true) } finally { g.close() }
  const c = await gate({ kind: 'create', seconds: 0 }, async () => ({ kind: 'enter' }))
  try { await c.type(0, '482913'); await c.type(1, '482913'); await c.click('建立'); assert.match(c.text(), /畫面已鎖住/); assert.equal(c.boxes().length, 1) } finally { c.close() }
})

test('#7891 連不上時照原話講，可以再試；按登出會送登出', async () => {
  const g = await gate({ kind: 'enter', seconds: 0 }, async step => { if (step === 'open') throw new Error('連不上 ASN') })
  try {
    await g.type(0, '482913'); assert.match(g.text(), /連不上 ASN/); await g.type(0, '482913'); assert.equal(g.asked.length, 2)
    await g.click('登出'); assert.deepEqual(g.asked.at(-1), ['logout', undefined])
  } finally { g.close() }
})

test('#7891 忘記 PIN：輸入畫面有一顆按鈕，按了送出；登入回來是設新的，兩次一樣才送；隔太久退回輸入並說原因', async () => {
  const g = await gate({ kind: 'enter', seconds: 0 })
  try { await g.click('忘記 PIN'); assert.deepEqual(g.asked, [['forgot', undefined]]) } finally { g.close() }
  const w = await gate({ kind: 'wait', seconds: 900 })
  try { await w.click('忘記 PIN'); assert.equal(w.asked.length, 1, '錯太多次在等的時候也能按') } finally { w.close() }
  const f = await gate({ kind: 'forgot', seconds: 0 }, async () => ({ kind: 'enter', text: '登入後隔太久了' }))
  try {
    assert.match(f.text(), /設新的 PIN/); assert.equal(f.boxes().length, 2); assert.equal(f.buttons().some(b => b.textContent.trim() === '忘記 PIN'), false)
    await f.type(0, '482913'); await f.type(1, '482913'); await f.click('儲存'); assert.deepEqual(f.asked, [['save', '482913']])
    assert.match(f.text(), /隔太久/); assert.match(f.text(), /畫面已鎖住/); assert.equal(f.boxes().length, 1)
  } finally { f.close() }
  const c = await gate({ kind: 'create', seconds: 0 })
  try { assert.equal(c.buttons().some(b => b.textContent.trim() === '忘記 PIN'), false) } finally { c.close() }
})
