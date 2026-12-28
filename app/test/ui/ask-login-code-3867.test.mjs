import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { ARM_MS, RESULT_EVERY_MS, normalizeList } from '../../ui/lib/notice/perm-ask.mjs'
import { LOGIN_CODE_TEXT, codeOk, pasteErrorText, loginResultOf, replyArgs } from '../../ui/lib/notice/login-code-ask.mjs'
import { boxView, recordText, waitsYou } from '../../ui/lib/notice/ask-box.mjs'
import { AsnLoginCode } from '../../ui/parts/login-code-box.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { REMOTE_ID, flush, remoteRow, start, theirs } from '../helpers/desk-ask-rig.mjs'

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const URL_OK = 'https://claude.ai/oauth/authorize?code=true&client_id=FAKEID&state=FAKESTATE'
const CODE = 'FAKECODE#FAKESTATE'
const label = STUCK_SCREENS.find(s => s.code === 'login_code').label
const stuck = { ...theirs, psm: label }
const loginRow = (over = {}) => remoteRow({ ask_kind: 'login_code', prompt_text: LOGIN_CODE_TEXT.lead, options: [], login_url: URL_OK, req_pub: 'FAKEPUB', ...over })

const reactiveAsk = over => ({ cur: { id: REMOTE_ID, login: { url: URL_OK, host: 'claude.ai' } }, busy: false, armed: true, error: '', waiting: false, result: null, ...over })

async function open(t) {
  const a = start(t, { friend: { ...theirs, psm: '' } })
  a.world.requests = [loginRow()]
  await a.show(stuck)
  t.mock.timers.tick(ARM_MS)
  return a
}

test('#3867 清單裡的登入碼請求：只留官方網域的網址與網域，其餘舊格式照舊', () => {
  const now = Date.now()
  const rows = [loginRow(), loginRow({ id: '11111111-2222-3333-4444-555555555556', login_url: 'https://evil.example/oauth/authorize' }), loginRow({ id: '11111111-2222-3333-4444-555555555557', login_url: undefined }), remoteRow({ id: '11111111-2222-3333-4444-555555555558' })]
  const list = normalizeList({ requests: rows }, () => '', now)
  assert.deepEqual(list.map(r => r.id), [REMOTE_ID, '11111111-2222-3333-4444-555555555558'])
  assert.deepEqual(list[0].login, { url: URL_OK, host: 'claude.ai' })
  assert.equal(list[1].login, null)
})

test('#3867 名單停在等你貼授權碼：對話出貼碼框，標題講登入，網址只顯示網域', async t => {
  const a = await open(t)
  const box = a.ask.askBox.value
  assert.equal(box.mode, 'code')
  assert.equal(box.title, LOGIN_CODE_TEXT.title('小丁'))
  assert.equal(a.ask.askBody.value.ask.cur.login.host, 'claude.ai')
  assert.equal(JSON.stringify(box).includes('FAKESTATE'), false, '框的內容不帶網址')
  assert.equal(waitsYou(stuck), true)
})

test('#3867 貼了授權碼按送出：只送編號與授權碼，結果回來留一行成功句並收框', async t => {
  const a = await open(t)
  await a.ask.askBody.value.acts.sendCode(CODE)
  assert.deepEqual(a.seen.replied, [{ id: REMOTE_ID, code: CODE }])
  a.world.requests = []
  a.world.recent = [{ id: REMOTE_ID, status: 'done' }]
  await a.tick(RESULT_EVERY_MS)
  assert.equal(a.said.at(-1).text, LOGIN_CODE_TEXT.sent)
  assert.equal(a.ask.askBox.value, null)
})

test('#3867 授權碼格式不對：不送出，錯誤字不回顯內容', async t => {
  const a = await open(t)
  const acts = a.ask.askBody.value.acts
  for (const bad of ['a b', '含中文', '', 'x'.repeat(513)]) {
    await acts.sendCode(bad)
    assert.equal(a.ask.askBody.value.ask.error === '' || a.ask.askBody.value.ask.error === LOGIN_CODE_TEXT.formatBad, true)
  }
  assert.deepEqual(a.seen.replied, [])
  assert.equal(a.ask.askBody.value.ask.error, LOGIN_CODE_TEXT.formatBad)
})

test('#3867 還沒到可以按的時間，或正在送：送出不作用', async t => {
  const a = start(t, { friend: { ...theirs, psm: '' } })
  a.world.requests = [loginRow()]
  await a.show(stuck)
  await a.ask.askBody.value.acts.sendCode(CODE)
  assert.deepEqual(a.seen.replied, [], '剛放上去還不能按')
})

test('#3867 失敗與取消：講白話原因，並說明終端還停在這一頁時可再貼一次', () => {
  const again = '。若終端還停在這一頁，框會再出現，可再貼一次'
  const fail = loginResultOf({ recent: [{ id: REMOTE_ID, status: 'failed', detail: '授權碼的格式不對，沒有送進終端' }] }, REMOTE_ID)
  assert.deepEqual(fail, { ok: false, text: `授權碼的格式不對，沒有送進終端${again}` })
  const gone = loginResultOf({ recent: [{ id: REMOTE_ID, status: 'cancelled', detail: '' }] }, REMOTE_ID)
  assert.deepEqual(gone, { ok: false, text: `沒有拿到可用的授權碼，已取消，沒有送進終端${again}` })
  assert.equal(loginResultOf({ recent: [{ id: REMOTE_ID, status: 'expired' }] }, REMOTE_ID).text, LOGIN_CODE_TEXT.noReply)
  assert.equal(loginResultOf({ recent: [{ id: REMOTE_ID, status: 'taken' }] }, REMOTE_ID), null)
  assert.equal(loginResultOf({ recent: [] }, REMOTE_ID), null)
})

test('#3867 後台的錯誤碼轉成白話', () => {
  assert.equal(pasteErrorText(new Error('perm_req_reply HTTP 409 already_answered')), LOGIN_CODE_TEXT.already)
  assert.equal(pasteErrorText(new Error('perm_req_reply HTTP 404 not_found')), LOGIN_CODE_TEXT.ended)
  assert.equal(pasteErrorText(new Error(LOGIN_CODE_TEXT.formatBad)), LOGIN_CODE_TEXT.formatBad)
  assert.equal(pasteErrorText(new Error('whatever')), '送出失敗，請稍後再試')
})

test('#3867 開啟登入頁：開的是完整網址，開不了顯示固定句', async t => {
  const a = await open(t)
  await a.ask.askBody.value.acts.openLogin()
  assert.deepEqual(a.seen.pages, [URL_OK])
  assert.equal(a.ask.askBody.value.ask.error, '')
})

test('#3867 授權碼的字元規則與橋端同一份', () => {
  for (const ok of [CODE, 'abc-DEF_123#xyz.~+/=', 'a'.repeat(512)]) assert.equal(codeOk(ok), true, ok)
  for (const bad of ['', 'a'.repeat(513), 'a b', 'a\tb', 'é', 'a\nb']) assert.equal(codeOk(bad), false, JSON.stringify(bad))
  assert.equal(replyArgs({ id: REMOTE_ID, login: null }, CODE), null)
  assert.deepEqual(replyArgs({ id: REMOTE_ID, login: { host: 'claude.ai' } }, CODE), { id: REMOTE_ID, code: CODE })
})

test('#3867 寫進對話的那一行只有結果句，沒有授權碼', () => {
  assert.equal(recordText({ login: { host: 'claude.ai' } }, 0, { ok: true, text: LOGIN_CODE_TEXT.sent }), LOGIN_CODE_TEXT.sent)
})

test('#3867 貼碼欄：密碼欄、關自動完成；沒貼碼送出灰著並說明；貼上後只顯示字數，送出後清空', async t => {
  const sent = []
  const m = mountComponent(AsnLoginCode, { ask: reactiveAsk({}), acts: { sendCode: c => sent.push(c), openLogin: () => {} } })
  t.after(() => m.unmount())
  const input = m.find('input')
  assert.equal(input.getAttribute('type'), 'password')
  assert.equal(input.getAttribute('autocomplete'), 'off')
  assert.equal(m.find('.asn-logincode-send').disabled, true)
  assert.ok(m.container.textContent.includes(LOGIN_CODE_TEXT.needCode))
  assert.ok(m.container.textContent.includes('claude.ai'))
  await m.trigger(input, 'input', { value: `  ${CODE} \n` })
  assert.equal(m.find('.asn-logincode-send').disabled, false)
  assert.ok(m.container.textContent.includes(LOGIN_CODE_TEXT.masked(CODE.length)))
  assert.equal(m.container.textContent.includes(CODE), false, '畫面文字不顯示授權碼')
  await m.trigger(m.find('.asn-logincode-send'), 'click')
  assert.deepEqual(sent, [CODE])
  assert.equal(input.value, '')
  assert.equal(m.find('.asn-logincode-send').disabled, true)
})

test('#3867 正在送：貼碼欄與送出都停用', async t => {
  const m = mountComponent(AsnLoginCode, { ask: reactiveAsk({ busy: true }), acts: { sendCode: () => {}, openLogin: () => {} } })
  t.after(() => m.unmount())
  assert.equal(m.find('input').disabled, true)
  assert.equal(m.find('.asn-logincode-send').disabled, true)
  assert.equal(m.find('.asn-logincode-open').disabled, true)
})

test('#3867 登入碼框走同一個詢問框：電腦與手機窄版共用，不另畫元件，不記錄任何內容', () => {
  const body = read('../../ui/parts/ask-box.mjs')
  assert.match(body, /<asn-login-code v-if="body && body\.ask\.cur\.login" :ask="body\.ask" :acts="body\.acts"><\/asn-login-code>\n\s*<asn-ask-body v-else-if="body"/)
  assert.doesNotMatch(body, /v-html=/)
  for (const f of ['../../ui/lib/notice/login-code-ask.mjs', '../../ui/parts/login-code-box.mjs']) assert.doesNotMatch(read(f), /console\.|localStorage|sessionStorage/, f)
  const tauri = read('../../ui/lib/core/tauri.mjs')
  assert.match(tauri, /permReqReply: args => call\('perm_req_reply', \{ id: args\.id, code: args\.code \}\)/)
  const lib = read('../../src-tauri/src/lib.rs')
  assert.equal(lib.split('relay_cmds::perm_req_reply').length - 1, 2, '電腦與手機兩份命令清單都要登記')
  assert.match(read('../../src-tauri/src/view/ask_show_cap.rs'), /ASK_SHOW_VERSION: u32 = 2;/)
})

test('#3867 舊格式的詢問：不帶登入網址的照舊走選項框', async t => {
  const a = start(t, { friend: { ...theirs, psm: '' } })
  await a.show(theirs)
  assert.equal(a.ask.askBox.value?.mode, 'choose')
})
