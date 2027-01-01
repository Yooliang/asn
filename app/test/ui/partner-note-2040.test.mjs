import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnPartnerNote } from '../../ui/parts/partner-note.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { noteMenuItems, noteTime, readPartnerNote } from '../../ui/lib/partner/partner-note.mjs'
import { manageItems } from '../../ui/lib/partner/archive.mjs'
import { buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { UNKNOWN_PARTNER_PLAIN } from '../../ui/lib/partner/partner-ops.mjs'
import { itemIcon } from '../../ui/lib/chat/line-icons.mjs'

const PID = 'p_00000000000000002040'
const F = (o = {}) => ({ id: 'H/小文', partnerId: PID, node: 'H', device: '家用機', agent: '小文', nick: '小文', engine: 'claude', status: 'online', ...o })
const AT = '2026-12-31T00:30:00Z'
const api = (reply, seen = []) => ({ partnerNote: async id => { seen.push(id); const r = typeof reply === 'function' ? reply() : reply; if (r instanceof Error) throw r; return r } })
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setImmediate(done)); await m.nextTick() } }
const drawer = m => m.document.body.querySelector('.m-ops.sheet > .m-ops-panel')
const popup = m => m.document.body.querySelector('.dlg-back > .dlg')
const press = (m, box, label) => m.trigger([...box.querySelectorAll('button')].find(b => b.textContent.trim() === label), 'click')

test('#2040 選單：每一家夥伴都有「固定提醒」，排在詳情後面；離線、沒登入也能看；雲端代理和終端機裡的程式不列', () => {
  const ctx = { machines: { H: { online: true, launcher: { profiles: [] } } }, loaded: true, signedIn: true }
  for (const engine of ['claude', 'pi', 'gemini', 'grok', 'codex']) for (const status of ['online', 'offline']) for (const signedIn of [true, false]) {
    const items = manageItems(F({ engine, status }), { ...ctx, signedIn })
    const at = items.findIndex(i => i.key === 'note')
    assert.deepEqual([items[at - 1].key, items[at].label, items[at].ok, items[at].reason], ['info', '固定提醒', true, ''], `${engine} ${status} ${signedIn}`)
    for (const surface of ['context', 'phone']) assert.ok(buildPartnerMenu(F({ engine, status }), { ...ctx, signedIn }, surface).some(i => /^(p:)?note$/.test(i.key) && i.ok), `${engine} ${surface}`)
  }
  assert.deepEqual(noteMenuItems(F({ engine: 'grok', kind: 'grok' })), [])
  assert.ok(!manageItems(F({ entryKind: 'process', agent: 'pi #303（前景）', engine: 'pi' }), ctx).some(i => i.key === 'note'))
  const [fresh] = noteMenuItems(F({ partnerId: undefined }))
  assert.deepEqual([fresh.ok, fresh.reason.length > 0], [false, true], '還沒有代號：反灰並說明')
  assert.ok(itemIcon({ key: 'p:note' }), 'LINE 外觀有自己的圖示')
})

test('#2040 點開看得到全文（換行照留、標記不當成網頁內容）和上次更新時間，只有「關閉」一顆按鈕', async () => {
  for (const layout of ['stack', 'split']) {
    const seen = []
    const text = '回信先講結論\n<b>不要</b>改別人的檔'
    const m = mountComponent(AsnPartnerNote, { friend: F(), api: api({ partner_id: PID, note: text, note_at: AT }, seen), layout })
    try {
      assert.match(m.document.body.textContent, /正在讀取/)
      await settle(m)
      const box = layout === 'stack' ? drawer(m) : popup(m)
      assert.ok(box, layout)
      assertNoEl(m.document.body, layout === 'stack' ? '.dlg-back' : '.m-ops', layout)
      assert.equal(box.querySelector('h2, h3').textContent, '小文 的固定提醒')
      assert.equal(box.querySelector('.partner-note').textContent, text)
      assert.ok(box.querySelector('.partner-note').classList.contains('keep-lines'))
      assert.ok(box.textContent.includes(`上次更新：${noteTime(AT)}`))
      assertNoEl(box, 'input, textarea', '只看不改')
      assert.deepEqual([...box.querySelectorAll('.partner-actions button')].map(b => b.textContent.trim()), ['關閉'])
      assert.deepEqual(seen, [PID], '只用夥伴代號問一次')
      await press(m, box, '關閉')
      assert.equal(m.emitted('close').length, 1)
    } finally { m.unmount() }
  }
})

test('#2040 還沒寫：說還沒寫，不留一個空框，也不寫更新時間', async () => {
  for (const reply of [{ partner_id: PID, note: null, note_at: null }, { partner_id: PID, note: '  ', note_at: AT }]) {
    const m = mountComponent(AsnPartnerNote, { friend: F(), api: api(reply), layout: 'stack' })
    try {
      await settle(m)
      assert.match(drawer(m).textContent, /小文 還沒有寫固定提醒/)
      assert.doesNotMatch(drawer(m).textContent, /上次更新/)
      assertNoEl(drawer(m), '.partner-note')
    } finally { m.unmount() }
  }
})

test('#2040 讀不到：講原因、給「再試一次」，再試成功就換成全文；不把後台的原文露出來', async () => {
  const replies = [new Error('partner_note HTTP 500 internal'), { partner_id: PID, note: '先講結論', note_at: AT }]
  const m = mountComponent(AsnPartnerNote, { friend: F(), api: api(() => replies.shift()), layout: 'stack' })
  try {
    await settle(m)
    assert.equal(drawer(m).querySelector('.asn-status.k-fail').textContent.trim(), '這次沒有讀到，請再試一次。')
    assert.doesNotMatch(drawer(m).textContent, /HTTP|還沒有寫/)
    await press(m, drawer(m), '再試一次')
    await settle(m)
    assertNoEl(drawer(m), '.asn-status.k-fail')
    assert.equal(drawer(m).querySelector('.partner-note').textContent, '先講結論')
  } finally { m.unmount() }
})

test('#2040 連按「再試一次」：先問的比較晚回來，也不會蓋掉後問到的內容', async () => {
  const waiting = []
  const slow = { partnerNote: () => new Promise((ok, no) => waiting.push({ ok, no })) }
  const m = mountComponent(AsnPartnerNote, { friend: F(), api: slow, layout: 'stack' })
  try {
    waiting[0].no(new Error('partner_note HTTP 500'))
    await settle(m)
    const again = [...drawer(m).querySelectorAll('button')].find(b => b.textContent.trim() === '再試一次')
    again.dispatchEvent(new m.document.defaultView.Event('click'))
    again.dispatchEvent(new m.document.defaultView.Event('click'))
    assert.equal(waiting.length, 3)
    waiting[2].ok({ partner_id: PID, note: '新的', note_at: AT })
    await settle(m)
    waiting[1].ok({ partner_id: PID, note: '舊的', note_at: AT })
    await settle(m)
    assert.equal(drawer(m).querySelector('.partner-note').textContent, '新的')
  } finally { m.unmount() }
})

test('#2040 讀取結果：名單上沒有這位、後台還沒更新、回的是別人的，三種各有說法，都不會當成「還沒寫」', async () => {
  const why = async reply => { const v = await readPartnerNote(api(reply), PID); assert.equal(v.state, 'failed'); return v.why }
  assert.equal(await why(new Error('partner_note HTTP 404 partner_not_found')), UNKNOWN_PARTNER_PLAIN)
  assert.equal(await why(new Error('partner_note HTTP 404 not_found')), '目前還看不到固定提醒，請晚點再試。')
  assert.equal(await why({ partner_id: 'p_00000000000000009999', note: '別人的' }), '這次沒有讀到，請再試一次。')
  assert.equal(await why({}), '這次沒有讀到，請再試一次。')
  assert.equal((await readPartnerNote({}, PID)).state, 'failed', '這個畫面沒有讀取的方法也講得出來')
})

test('#2040 對話標頭的選單點「固定提醒」：窄版是抽屜、電腦是跳出框，按返回收得掉，關掉或換人就放掉返回記錄', async () => {
  for (const layout of ['stack', 'split']) {
    const back = [], freed = []
    const hold = name => fn => { back.push([name, fn]); return () => freed.push(name) }
    const dialogHolds = { takeover: hold('takeover'), partnerOp: hold('partnerOp'), modelPick: hold('modelPick'), partnerNote: hold('partnerNote') }
    const m = mountComponent(ActionBar, { friend: F(), selfNode: 'H', skin: 'aero', layout, dialogHolds, api: api({ partner_id: PID, note: '先講結論', note_at: AT }) })
    const box = () => layout === 'stack' ? drawer(m) : popup(m)
    const open = async () => {
      await m.trigger(m.find('[data-slot="manage"]'), 'click'); await settle(m)
      await m.trigger([...m.document.body.querySelectorAll('.ab-ops [role="menuitem"]')].find(b => b.textContent.includes('固定提醒')), 'click'); await settle(m)
      assert.match(box().textContent, /先講結論/, layout)
      assertNoEl(m.document.body, layout === 'stack' ? '.dlg-back' : '.m-ops.sheet', layout)
    }
    try {
      await settle(m)
      await open()
      assert.deepEqual(back.map(b => b[0]), ['partnerNote'], layout)
      assert.equal(back[0][1](), true); await settle(m)
      assert.ok(!box(), '按返回收得掉')
      await open()
      await press(m, box(), '關閉'); await settle(m)
      assert.ok(!box(), '按關閉收得掉')
      assert.equal(freed.length, 2, '按關閉也放掉返回記錄')
      await open()
    } finally { m.unmount() }
    assert.deepEqual(freed, ['partnerNote', 'partnerNote', 'partnerNote'], '開著就離開也放掉')
  }
})

test('#2040 接線：名單頁與聊天窗都把「固定提醒」接到這個框，窄版用抽屜、返回鍵收得掉', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.html'), /<asn-partner-note v-if="noteDlg\.open" [^>]*:layout="paneOnly \? 'stack' : 'split'"/)
  assert.match(read('pages/list/list.js'), /bindNarrowBoxBack\('partner-note', \{ state: noteDlg, hide: closeNoteDlg \}/)
  assert.match(read('pages/list/buddy-menu.mjs'), /it\.key === NOTE_KEY\) \{ Object\.assign\(noteDlg, \{ open: true, friend: f \}\); return \}/)
  assert.match(read('lib/chat/actionbar.mjs'), /op === NOTE_KEY\) \{ noteOpen\.value = true; return \}/)
  assert.match(read('lib/chat/actionbar.mjs'), /<asn-partner-note v-if="noteOpen" :layout="layout"/, '對話標頭打開的也跟著窄版用抽屜')
  assert.match(read('lib/chat/actionbar.mjs'), /watch\(noteOpen, on => \{ if \(on\) noteHeld = props\.dialogHolds\?\.partnerNote\(\(\) => \{ noteOpen\.value = false; return true \}\)/, '對話標頭打開的也要登記返回鍵')
  assert.match(read('lib/chat/actionbar.mjs'), /onBeforeUnmount\(\(\) => noteHeld\?\.\(\)\)/, '標頭卸載要釋放返回記錄')
  assert.match(read('pages/list/narrow-claim-back.mjs'), /partnerNote: createBoxHold\('head-partner-note', sheetNav\)/, '標頭打開的要有自己的返回記錄，不跟名單層 partner-note 撞名')
  assert.match(read('lib/chat/actionbar.mjs'), /watch\(\(\) => props\.friend\?\.id, \(\) => \{[^\n]*noteOpen\.value = false;/, '聊天窗換到另一位就收掉，不留著上一位的內容')
})
