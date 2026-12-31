import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { desktopExtras } from '../../ui/lib/core/tauri.mjs'
import { flush, mine2, offer, own1, PID, PID2, remoteRow, rounds, start, theirs } from '../helpers/desk-ask-rig.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { ARM_MS, WATCH_MS, normalizeList } from '../../ui/lib/notice/perm-ask.mjs'
import { LOCAL_ASK_MS } from '../../ui/lib/notice/desk-ask.mjs'
import { localRow } from '../../ui/lib/notice/desk-ask-api.mjs'
import { AsnAskBody } from '../../ui/parts/ask-box.mjs'
import { SecurityAccountPanel } from '../../ui/lib/settings/security-account-panel.mjs'
import { ACCOUNT_SECURITY_TEXT } from '../../ui/lib/settings/account-security.mjs'
import { SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'

const READING = { plain: '它想刪掉一個資料夾', options: [{ n: 1, plain: '讓它刪' }, { n: 3, plain: '不讓它刪' }] }
const rowOf = over => normalizeList({ requests: [localRow({ ...offer(), ...over }, { node: 'me', partnerId: 'p_' + '1'.repeat(20) }, Date.now() + 60_000)] })[0]
const labels = a => a.ask.askBody.value.view.opts.map(o => o.label)

async function opened(t) {
  const a = start(t)
  await a.tick(LOCAL_ASK_MS)
  await a.tick(ARM_MS)
  assert.equal(a.ask.askBody.value.ask.armed, true)
  return a
}

test('#8930 原本的按鈕先出、可以按；解讀好了才補上，按鈕的字和順序不變，重新等一下才能按', async t => {
  const a = await opened(t)
  assert.equal(a.ask.askBody.value.ask.cur.reading, null)
  const before = labels(a), id = a.ask.askBody.value.ask.cur.id
  a.world.offer = { ...offer(), reading: READING }
  await a.tick(WATCH_MS)
  const { ask } = a.ask.askBody.value
  assert.equal(ask.cur.reading.plain, READING.plain)
  assert.deepEqual(ask.cur.reading.notes, { 1: '讓它刪', 3: '不讓它刪' })
  assert.deepEqual([labels(a), ask.cur.id], [before, id])
  assert.equal(ask.armed, false, '畫面剛變，免得正要按的按到別顆')
  await a.tick(ARM_MS)
  assert.equal(a.ask.askBody.value.ask.armed, true)
  await a.tick(WATCH_MS)
  assert.equal(a.ask.askBody.value.ask.armed, true, '同一份解讀不會每次都重等')
})

test('#8930 正按著一顆的時候解讀到了：先不動畫面，放開之後才補', async t => {
  const a = await opened(t)
  const { acts, view } = a.ask.askBody.value
  a.world.offer = { ...offer(), reading: READING }
  await a.tick(WATCH_MS - ARM_MS - 300)
  const before = a.seen.offered.length
  acts.holdStart({ ...view.opts[0], hold: true })
  await a.tick(600)
  assert.equal(a.ask.askBody.value.holding, 1, '還按著')
  assert.ok(a.seen.offered.length > before, '按著的時候巡檢真的跑了一輪')
  assert.deepEqual([a.ask.askBody.value.ask.cur.reading, a.ask.askBody.value.ask.armed], [null, true])
  acts.holdEnd()
  await a.tick(WATCH_MS)
  assert.equal(a.ask.askBody.value.ask.cur.reading.plain, READING.plain)
  assert.deepEqual(a.seen.chosen, [])
})

test('#8930 已經換看另一位的框，前一位的解讀才晚到：現在這個框的按鈕不停下來', async t => {
  const a = await opened(t)
  const quick = a.local.offer, late = []
  a.local.offer = id => (id === PID ? new Promise(done => late.push(done)) : quick(id))
  a.world.offers = { [PID2]: { ...offer(), hash: 'b'.repeat(64) } }
  await a.tick(WATCH_MS)
  assert.ok(late.length > 0)
  await a.show(mine2)
  await a.tick(LOCAL_ASK_MS)
  await a.tick(ARM_MS)
  const now = a.ask.askBody.value.ask.cur
  assert.deepEqual([now.partnerId, a.ask.askBody.value.ask.armed], [PID2, true])
  for (const done of late) done({ ...offer(), reading: READING })
  await flush()
  assert.deepEqual([a.ask.askBody.value.ask.armed, now.reading], [true, null])
})

test('#8930 別台夥伴的框（手機、別台電腦）：後台晚一點才帶解讀，同一筆補上，選項不變', async t => {
  const a = start(t, { friend: theirs })
  await a.bell()
  const { cur } = a.ask.askBody.value.ask
  assert.equal(cur.reading, null)
  a.world.requests = [remoteRow({ reading: { plain: READING.plain, options: [READING.options[0]] } })]
  await a.tick(WATCH_MS)
  assert.equal(a.ask.askBody.value.ask.cur.id, cur.id)
  assert.deepEqual(a.ask.askBody.value.ask.cur.reading, { plain: READING.plain, notes: { 1: '讓它刪' } })
})

test('#8930 問這台的程式時帶著現在的語言', async t => {
  const langs = []
  setLang('en')
  t.after(() => setLang('zh-Hant'))
  const a = start(t)
  a.local.offer = async (id, lang) => { langs.push(lang); return offer() }
  await a.tick(LOCAL_ASK_MS)
  assert.deepEqual([...new Set(langs)], ['en'])
})

test('#8930 名單上的大手只看顏色：不帶語言照樣拿得到框，不叫模型', async t => {
  const rust = fs.readFileSync(new URL('../../src-tauri/src/view/ask_local.rs', import.meta.url), 'utf8')
  const args = rust.match(/fn partner_ask_offer\((.*)\) -> /)[1].split(/, (?=\w+: )/).map(a => a.split(/: (.*)/))
  const must = args.filter(([, type]) => !/^(State|Option)</.test(type)).map(([name]) => name.replace(/_(\w)/g, (_, c) => c.toUpperCase()))
  const real = host, sent = []
  setHost({ ...real, invoke: async (cmd, given) => {
    const got = JSON.parse(JSON.stringify(given))
    sent.push([cmd, got])
    for (const name of must) if (!(name in got)) throw new Error(`missing required key ${name}`)
    return { ...offer(), complete: false }
  } })
  t.after(() => setHost(real))
  const a = start(t, { friend: null, roster: [own1], hands: true })
  a.local.offer = desktopExtras.partnerAskOffer
  await rounds(a, 2)
  assert.deepEqual(sent[0], ['partner_ask_offer', { partnerId: PID }])
  assert.equal(a.ask.handOf(own1), 'danger')
})

test('#8930 選項的解讀對不上原本的按鈕就只留整體那句；沒有整體那句就當沒有解讀', () => {
  assert.equal(rowOf().reading, null)
  for (const options of [[READING.options[0]], [...READING.options].reverse(), [...READING.options, { n: 4, plain: '全部允許' }], [{ n: 1 }, { n: 3, plain: 'x' }], 'x', null]) {
    assert.deepEqual(rowOf({ reading: { plain: READING.plain, options } }).reading, { plain: READING.plain, notes: {} }, JSON.stringify(options))
  }
  for (const reading of [{ options: READING.options }, { plain: '' }, 'x', 3, null]) assert.equal(rowOf({ reading }).reading, null, JSON.stringify(reading))
})

test('#8930 框裡看得到解讀和「僅供參考」，每顆按鈕同時有原文和白話；選完就不再顯示解讀', () => {
  const cur = rowOf({ reading: READING })
  const view = { opts: cur.options.map(o => ({ ...o, kind: 'other', hold: false })), risk: null, trunc: '', held: false }
  const ask = { cur, armed: true, busy: false, error: '', waiting: false, result: null }
  const m = mountComponent(AsnAskBody, { ask, view, acts: {} })
  try {
    assert.ok(m.container.textContent.includes('AI 解讀，僅供參考：它想刪掉一個資料夾'))
    assert.deepEqual(m.findAll('.m-term-opt').map(b => [b.querySelector('.m-opt-t').textContent, b.querySelector('.m-opt-desc').textContent]), [['Yes', '讓它刪'], ['No', '不讓它刪']])
  } finally { m.unmount() }
  const done = mountComponent(AsnAskBody, { ask: { ...ask, result: { ok: true, text: '好了' } }, view, acts: {} })
  try { assert.ok(!done.container.textContent.includes('AI 解讀')) } finally { done.unmount() }
  const none = mountComponent(AsnAskBody, { ask: { ...ask, cur: rowOf() }, view, acts: {} })
  try { assert.ok(!none.container.textContent.includes('AI 解讀') && none.findAll('.m-opt-desc').length === 0) } finally { none.unmount() }
})

test('#8930 安全性頁有「選項畫面智慧解讀」：電腦、手機改得動，網頁只能看並寫去哪裡改', async () => {
  const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  for (const [editable, phoneRows] of [[true, false], [true, true], [false, false]]) {
    const store = { keep_photo_location: false, screen_reading: true }, sent = []
    const api = { status: async () => ({ signed_in: true }), getAccountSecurity: async () => ({ ...store }), setAccountSecurity: async (k, on) => { sent.push([k, on]); store[k] = on; return { ...store } } }
    const m = mountComponent(SecurityAccountPanel, { api, editable, phoneRows })
    try {
      await settle(m)
      const toggle = m.find(`button[aria-label="${SECURITY_TEXT.screenReading}"]`)
      assert.equal(toggle.getAttribute('aria-checked'), 'true')
      await m.trigger(toggle, 'click')
      await settle(m)
      assert.deepEqual(sent, editable ? [['screen_reading', false]] : [])
      assert.equal(m.findAll('.asn-note').some(n => n.textContent === ACCOUNT_SECURITY_TEXT.webOnly), !editable)
    } finally { m.unmount() }
  }
})

test('#8930 按鈕底下的白話折成兩行時，行距跟按鈕的字一樣', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/ask-box.css', import.meta.url), 'utf8')
  const same = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, , body]) => body.includes('line-height:1.5')).flatMap(([, names]) => names.trim().split(','))
  assert.ok(same.includes('.m-term-opt .m-opt-desc'), same.join('、'))
})
