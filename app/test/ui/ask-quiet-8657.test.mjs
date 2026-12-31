import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { REMOTE_ID, PID, PID2, RED_ID, away1, away2, flush, offer, own1, own2, remoteRow, rounds, start } from '../helpers/desk-ask-rig.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { ARM_MS, AUTOCLOSE_MS, RESULT_EVERY_MS, WATCH_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { QUIET_MS, waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { SENT_MS } from '../../ui/lib/notice/desk-ask-api.mjs'
import { ASK_KIND, buildLocalNotices } from '../../ui/lib/notice/notice-local.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { withoutAsn } from '../../ui/lib/roster/roster.mjs'
import { registerSink, setForeground } from '../../ui/lib/notice/notify.mjs'
import { createAskQuiet } from '../../ui/lib/notice/ask-quiet.mjs'
import { AsnAskBox } from '../../ui/parts/ask-box.mjs'

const NEW_ID = REMOTE_ID.replace(/5$/, '7')
const ming = { ...away1, nick: '小明' }, hua = { ...away2, nick: '阿華' }
const bao = { ...away1, id: 'f9', nick: '小寶', partnerId: 'p_' + '9'.repeat(20), psm: '' }
const loginRow = (id, url) => remoteRow({ id, ask_kind: 'login_code', login_url: url, options: [] })
const URL_A = 'https://claude.ai/oauth/authorize?state=a', URL_B = 'https://claude.ai/oauth/authorize?state=b'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const calm = f => ({ ...f, psm: '' })

const press = a => { const { acts, view } = a.ask.askBody.value; acts.press(view.opts[0]); return flush() }
const settle = async (a, id, status = 'done') => {
  a.world.requests = a.world.requests.filter(r => r.id !== id)
  a.world.recent = [...a.world.recent, { id, status }]
  await a.tick(RESULT_EVERY_MS)
}
const answer = async (a, id, status) => {
  await a.bell({})
  await a.tick(ARM_MS + 10)
  assert.equal(a.ask.askBody.value?.ask.cur?.id, id)
  await press(a)
  await settle(a, id, status)
}
const both = () => [remoteRow(), remoteRow({ id: RED_ID, partner_id: PID2 })]
const askTwo = async (t, over = {}) => {
  const a = start(t, { friend: ming, roster: [ming, hua, bao], ...over })
  a.world.requests = both()
  await answer(a, REMOTE_ID)
  await a.show(hua)
  await answer(a, RED_ID)
  return a
}

const listLine = read('../../ui/pages/list/core-roster.mjs').split('\n').find(l => l.startsWith('export const localNotices = '))
const pageOf = (quiet, friends, pendingRows = []) => {
  const deps = {
    computed: Vue.computed, buildLocalNotices, withoutAsn, waitsChoice, friends: Vue.ref(friends), pendingRows: Vue.ref(pendingRows), askQuiet: quiet,
    launchUnseen: { st: { pending: null } }, keyless: {}, unnumberedList: Vue.ref([]), nodeNames: Vue.ref({}), localDismiss: { st: {} }, noticeD: { st: { list: [] } },
  }
  const list = new Function(...Object.keys(deps), `${listLine.replace(/^export /, '')}\nreturn localNotices`)(...Object.values(deps))
  return () => list.value.filter(r => r.kind === ASK_KIND).map(r => r.friendId)
}

test('#8657 連答兩位：第一位的框、名單的手、通知頁都還安靜著', async t => {
  const a = await askTwo(t)
  const page = pageOf(a.quiet, [ming, hua])
  assert.deepEqual([a.ask.handOf(ming), a.ask.handOf(hua), page()], ['', '', []])
  await a.show(ming)
  assert.equal(a.ask.askBox.value, null)
  await a.show(hua)
  assert.equal(a.ask.askBox.value, null)
})

test('#8657 連答兩位：系統通知不會說第一位又在等', async t => {
  const log = []
  t.after(registerSink('系統通知', { show: m => log.push(m.text), withdraw: () => {} }))
  setForeground(() => false)
  t.after(() => setForeground(null))
  const a = await askTwo(t, { entry: true })
  await a.show(bao)
  await rounds(a, 2)
  assert.deepEqual(log, ['阿華 等待選擇'])
})

test('#8657 每一位各算各的時間；時間到了名單還說在等，手就回來', async t => {
  const a = start(t, { friend: ming, roster: [ming, hua] })
  a.world.requests = both()
  await answer(a, REMOTE_ID)
  await a.tick(60_000)
  await a.show(hua)
  await answer(a, RED_ID)
  await a.tick(QUIET_MS - 60_000)
  assert.deepEqual([a.ask.handOf(ming), a.ask.handOf(hua)], ['normal', ''])
  await a.tick(60_000 + ARM_MS)
  assert.equal(a.ask.handOf(hua), 'normal')
})

test('#8657 電腦時鐘往回一小時：照樣兩分半後就不安靜了', async t => {
  const a = start(t, { friend: ming, roster: [ming] })
  await answer(a, REMOTE_ID)
  const now = Date.now
  t.mock.method(Date, 'now', () => now() - 3_600_000)
  await a.tick(QUIET_MS)
  assert.equal(a.ask.handOf(ming), 'normal')
})

test('#8657 沒送成的那一位馬上不安靜，別位不受影響', async t => {
  const a = await askTwo(t)
  a.world.requests = [remoteRow({ id: NEW_ID })]
  await a.show(ming)
  await answer(a, NEW_ID, 'failed')
  assert.deepEqual([a.ask.handOf(ming), a.ask.handOf(hua)], ['normal', ''])
})

test('#8657 名單更新成不等了，之後又說在等：是新的題目，手馬上出來', async t => {
  const a = await askTwo(t)
  await a.rosterIs([calm(ming), hua])
  assert.equal(a.ask.handOf(calm(ming)), '')
  await a.rosterIs([ming, hua])
  assert.deepEqual([a.ask.handOf(ming), a.ask.handOf(hua)], ['normal', ''])
  assert.deepEqual(pageOf(a.quiet, [ming, hua])(), [ming.id])
})

test('#8657 答的時候名單還沒跟上：晚到的「在等」不算新的題目；離線一下也不算更新過', async t => {
  const a = start(t, { friend: calm(ming), roster: [calm(ming), hua] })
  await a.show(ming)
  await answer(a, REMOTE_ID)
  await a.rosterIs([calm(ming), calm(hua)])
  await a.rosterIs([ming])
  assert.equal(a.ask.handOf(ming), '')
  await a.rosterIs([{ ...ming, status: 'offline', psm: '' }])
  await a.rosterIs([ming])
  assert.equal(a.ask.handOf(ming), '')
})

test('#8657 同一位馬上又問一題：框出來，切走以後手和通知頁都還在', async t => {
  const a = await askTwo(t)
  a.world.requests = [remoteRow({ id: NEW_ID })]
  await a.show(ming)
  assert.equal(a.ask.askBody.value?.ask.cur.id, NEW_ID)
  await a.show(hua)
  assert.equal(a.ask.askBox.value, null)
  assert.equal(a.ask.handOf(ming), 'normal')
  assert.deepEqual(pageOf(a.quiet, [ming, hua])(), [ming.id])
})

test('#8657 沒在看的那位又問一題：名單去拿內容時認得出來，不用等安靜的時間過完', async t => {
  const a = await askTwo(t, { hands: true })
  await a.show(bao)
  await rounds(a, 3)
  assert.equal(a.ask.handOf(ming), '')
  a.world.requests = [remoteRow({ id: NEW_ID })]
  for (let i = 0; i < 11; i++) { await a.bell(); await rounds(a) }
  assert.deepEqual([a.ask.handOf(ming), a.ask.handOf(hua)], ['normal', ''])
})

test('#8657 自己這台的：剛按完畫面還沒重畫的那幾秒不算新的題目，過了還在才算', async t => {
  const a = start(t, { friend: own1, roster: [own1, own2], hands: true })
  a.world.offers = { [PID]: offer(), [PID2]: { ...offer(), hash: 'b'.repeat(64) } }
  await a.tick(3_000)
  await a.tick(ARM_MS)
  await press(a)
  await a.tick(RESULT_EVERY_MS)
  await a.show(own2)
  await rounds(a)
  assert.equal(a.ask.handOf(own1), '')
  await a.tick(SENT_MS)
  await rounds(a)
  assert.equal(a.ask.handOf(own1), 'normal')
})

test('#8657 通知頁：名單那位剛答過，還沒收掉的暫時列也不列出來', () => {
  const listed = { ...ming, node: 'w', agent: '小明', id: `w/${PID}` }
  const row = { ...pendingFriend({ node: 'w', device: '辦公室', name: '小明', profileId: 'claude', mode: 'window', t0: 1 }), stuck: 'permission', psm: ming.psm }
  assert.deepEqual(pageOf({ has: id => id === listed.id }, [listed], [row])(), [])
  assert.deepEqual(pageOf({ has: () => false }, [listed], [row])(), [listed.id])
})

const slowNext = (a, api = a.remote, fn = 'permReqList') => {
  const real = api[fn]
  let let_go
  api[fn] = async (...args) => { api[fn] = real; const got = await real(...args); await new Promise(r => { let_go = r }); return got }
  return async () => { let_go(); await flush() }
}

test('#8657 答題之前送出的查詢晚到：答過的題目不會再出現', async t => {
  const a = start(t, { friend: ming, roster: [ming] })
  await a.bell({})
  await a.tick(ARM_MS + 10)
  const arrive = slowNext(a)
  await a.bell({})
  await press(a)
  await settle(a, REMOTE_ID)
  assert.equal(a.ask.askBox.value, null)
  await arrive()
  await a.tick(ARM_MS + 10)
  assert.deepEqual([a.ask.askBox.value, a.ask.askBody.value], [null, null])
})

test('#8657 送出授權碼之前的查詢晚到：那個登入要求不會再出現', async t => {
  const a = start(t, { friend: ming, roster: [ming] })
  a.world.requests = [loginRow(REMOTE_ID, URL_A)]
  await a.bell({})
  await a.tick(ARM_MS + 10)
  const arrive = slowNext(a)
  await a.bell({})
  a.ask.askBody.value.acts.sendCode('code-a')
  await flush()
  await settle(a, REMOTE_ID)
  await arrive()
  assert.deepEqual([a.seen.replied.length, a.ask.askBody.value], [1, null])
})

test('#8657 晚到的查詢不收，馬上再查一次：那段時間新來的題目照樣出來', async t => {
  const a = start(t, { friend: ming, roster: [ming] })
  await a.bell({})
  await a.tick(ARM_MS + 10)
  const arrive = slowNext(a)
  await a.bell({})
  await press(a)
  await settle(a, REMOTE_ID)
  a.world.requests = [remoteRow({ id: NEW_ID })]
  await arrive()
  assert.equal(a.ask.askBody.value?.ask.cur.id, NEW_ID)
})

test('#8657 自己這台的：讀畫面的回覆晚到，答過的題目也不會再出現', async t => {
  const a = start(t, { friend: own1, roster: [own1] })
  await a.tick(3_000)
  await a.tick(ARM_MS)
  const arrive = slowNext(a, a.local, 'offer')
  await a.bell({})
  await press(a)
  a.world.offer = null
  await a.tick(RESULT_EVERY_MS)
  await a.tick(SENT_MS)
  await arrive()
  assert.equal(a.ask.askBody.value, null)
  a.world.offer = offer()
  await rounds(a)
  assert.ok(a.ask.askBody.value, '同一題真的再問一次照樣出來')
})

test('#8657 在電腦上處理掉的題目：晚到的查詢也叫不回來', async t => {
  const a = start(t, { friend: ming, roster: [ming] })
  await a.bell({})
  const arrive = slowNext(a)
  await a.bell({})
  a.world.requests = []
  await a.tick(WATCH_MS)
  await a.tick(AUTOCLOSE_MS)
  assert.equal(a.ask.askBody.value, null)
  await arrive()
  assert.deepEqual([a.ask.askBox.value, a.ask.askBody.value], [null, null])
})

for (const [say, url, left] of [['換了一個登入網址：貼好的碼清掉', URL_B, ''], ['同一個登入網址重新要：貼好的碼留著', URL_A, 'code-a']]) test(`#8657 ${say}`, async t => {
  const a = start(t, { friend: ming, roster: [ming] })
  a.world.requests = [loginRow(REMOTE_ID, URL_A)]
  await a.bell({})
  const m = mountComponent({
    components: { AsnAskBox },
    setup: () => ({ box: a.ask.askBox, body: a.ask.askBody }),
    template: '<asn-ask-box v-if="box" :box="box" :body="body"></asn-ask-box>',
  })
  t.after(() => m.unmount())
  const input = m.find('input')
  input.value = 'code-a'
  await m.trigger(input, 'input')
  a.world.requests = [loginRow(NEW_ID, url)]
  await a.bell({})
  await a.tick(ARM_MS + 10)
  assert.equal(a.ask.askBody.value.ask.cur.id, NEW_ID)
  await m.nextTick()
  assert.equal(m.find('input').value, left)
  await m.trigger(m.find('.asn-logincode-send'), 'click')
  await flush()
  assert.deepEqual(a.seen.replied, left ? [{ id: NEW_ID, code: left }] : [])
})

test('#8657 分開的對話視窗答完，名單那邊跟著安靜；不安靜了也會說', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.Vue ??= Vue
  const list = createAskQuiet(), sent = []
  const line = read('../../ui/pages/list/chat-open.mjs').split('\n').find(l => l.includes("c.op === 'ask-quiet'"))
  const hear = new Function('c', 'askQuiet', line.trim().replace(/^else /, ''))
  const code = read('../../ui/pages/chat/chat.js').match(/quiet: (createAskQuiet\(.*\)),\n/)[1]
  const chat = new Function('createAskQuiet', 'emit', `return ${code}`)(createAskQuiet, (event, c) => { sent.push(event); hear(c, list) })
  chat.start('f1', REMOTE_ID)
  assert.deepEqual([list.has('f1'), list.has('f2'), sent], [true, false, ['asn:cmd']])
  list.asked('f1', REMOTE_ID)
  assert.equal(list.has('f1'), true, '題目編號有一起帶過去')
  chat.end('f1')
  assert.equal(list.has('f1'), false)
})

test('#8657 清單頁：對話裡的框、暫時列的框、通知頁用同一份安靜記號', () => {
  assert.match(read('../../ui/pages/list/list.js'), /useDeskAsk\(\{[^\n]*, quiet: askQuiet, pace: listPace \}\)/)
  assert.equal(read('../../ui/pages/list/use-desk-ask.mjs').match(/openPage, quiet,/g).length, 2)
})
