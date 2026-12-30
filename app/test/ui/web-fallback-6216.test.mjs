import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINK_REST_MS } from '../../ui/lib/link/link-line.mjs'
import { LINK_LATE_MS, LINK_SPREAD_MS } from '../../ui/lib/web/web-link.mjs'
import { BELL_DOWN_TEXT, BELL_MAX_FAILURES, LINK_DOWN_TEXT } from '../../ui/lib/web/web-bell.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { linkWorld, settle, spin, until } from '../helpers/web-link-rig.mjs'
import { relayDb, resumeWorld } from '../helpers/web-resume-rig.mjs'

const TOPIC = 'realtime:relay-bell-web'
const joinBell = bell => bell.push({ event: 'phx_reply', topic: TOPIC, payload: { status: 'ok' } })
const run = (name, fn) => test(name, async () => {
  const worlds = []
  try { await fn(w => { worlds.push(w); return w }) } finally { for (const w of worlds) w.end() }
})
const begin = async (keep, options) => {
  const db = relayDb()
  await db.say('g1', '早')
  const w = keep(await resumeWorld(db, options))
  return { db, w, tab: w.tabs[0], page: w.pages[0] }
}

run('#6216 常駐層掛掉：滿五分鐘、舊門鈴也沒連著才用白話提示；期間背景一直重連', async keep => {
  const { w, tab } = await begin(keep)
  w.sockets[0].drop(1006)
  await tab.time.pass(LINK_LATE_MS)
  assert.equal(tab.notice, '')
  await tab.time.pass(1100)
  assert.equal(tab.notice, 'web_link_down')
  assert.ok(w.sockets.length > 3)
  assert.ok(w.logs.some(l => l.includes('超過五分鐘沒接上')))
})

run('#6216 常駐層掛掉但舊門鈴還連著：新信照樣即時，不跳「暫時不通」；自動退回門鈴拉信，不漏', async keep => {
  const { db, w, tab, page } = await begin(keep)
  joinBell(w.bells[0])
  w.sockets[0].drop(1006)
  await tab.time.pass(LINK_LATE_MS + 1100)
  assert.equal(tab.notice, '')
  db.mail('掛掉時來的')
  w.bells[0].push({ event: 'broadcast', payload: { event: 'bell', payload: { kind: 'mail' } } })
  await until(() => page.texts().length === 1)
  assert.deepEqual(page.texts(), ['掛掉時來的'])
})

run('#6216 恢復：先補漏、補完才收提示', async keep => {
  const { db, w, tab, page } = await begin(keep)
  w.sockets[0].drop(1006)
  await tab.time.pass(LINK_LATE_MS + 1100)
  assert.equal(tab.notice, 'web_link_down')
  db.mail('漏的')
  const n = db.resumes.length
  const go = db.pause()
  while (w.open().length === 0) await tab.time.pass(1000)
  await w.open()[0].accept()
  await until(() => db.resumes.length === n + 1)
  await spin()
  assert.deepEqual([tab.notice, page.texts()], ['web_link_down', []])
  go()
  await until(() => tab.notice === '')
  await until(() => page.texts().length === 1)
  assert.deepEqual([tab.notice, page.texts()], ['', ['漏的']])
})

run('#6216 常駐層掛著時舊門鈴接回來：已經跳出的「暫時不通」要收起', async keep => {
  const { w, tab } = await begin(keep)
  w.sockets[0].drop(1006)
  await tab.time.pass(LINK_LATE_MS + 1100)
  assert.equal(tab.notice, 'web_link_down')
  joinBell(w.bells[0])
  await settle()
  assert.equal(tab.notice, '')
})

const killBell = async (w, tab) => {
  for (let i = 0; i < BELL_MAX_FAILURES; i += 1) { w.bells.at(-1).drop(1006); if (i < BELL_MAX_FAILURES - 1) tab.bellRetry(); await settle() }
  assert.equal(tab.services.bell.failures(), BELL_MAX_FAILURES)
}

run('#6216 舊門鈴放棄：常駐連線好好的就不提示；旗標關著照舊馬上提示門鈴那一則', async keep => {
  const { w, tab } = await begin(keep)
  await killBell(w, tab)
  assert.equal(tab.notice, '')
  const off = keep(linkWorld({ env: {} }))
  const plain = off.tab()
  await settle()
  await killBell(off, plain)
  assert.equal(plain.notice, 'web_bell_down')
})

run('#6216 按「重新連線」兩條都馬上再試、提示先收起', async keep => {
  const { w, tab } = await begin(keep)
  tab.services.bell.stop()
  w.sockets[0].drop(1006)
  await tab.time.pass(LINK_LATE_MS + 1100)
  const n = w.sockets.length
  const open = w.open().length
  tab.press()
  await settle()
  assert.equal(tab.notice, '')
  assert.deepEqual([w.sockets.length, w.open().length], [n + 1, 1], `按之前有 ${open} 條`)
  await tab.time.pass(LINK_LATE_MS + 1100)
  assert.equal(tab.notice, 'web_link_down')
})

run('#6216 後台不讓這個帳號連（旗標收回）：不提示不通，回到只用門鈴', async keep => {
  const { w, tab } = await begin(keep)
  w.account = false
  w.sockets[0].drop(1006)
  await tab.time.pass(LINK_LATE_MS + LINK_REST_MS)
  assert.equal(tab.notice, '')
})

run('#6216 帳號旗標沒開：不領憑證、不開常駐連線、不提示，跟現在一樣', async keep => {
  const w = keep(linkWorld())
  w.account = false
  const tab = w.tab()
  await settle()
  await tab.time.pass(LINK_LATE_MS * 2)
  assert.deepEqual([w.sockets.length, w.calls.filter(a => a !== 'asn_presence'), tab.notice, tab.services.link.state()], [0, ['whoami'], '', 'off'])
})

run('#6216 重連隨機錯開：第一次馬上連，斷了之後在退避外再等零到十秒，每個網頁不一樣', async keep => {
  const { w, tab } = await begin(keep)
  assert.equal(tab.time.now(), 0)
  w.spread = 0.5
  w.sockets[0].drop(1006)
  await tab.time.pass(1000 + LINK_SPREAD_MS / 2 - 1)
  assert.equal(w.sockets.length, 1)
  await tab.time.pass(1)
  assert.equal(w.sockets.length, 2)
})

test('#6216 提示走現有的訊息表與頂端橫幅，白話、不夾英文，跟門鈴那則同一個位置與等級', () => {
  const rows = Object.fromEntries(MESSAGES.map(r => [r.key, r]))
  const { web_link_down: link, web_bell_down: bell } = rows
  assert.equal(link.text, LINK_DOWN_TEXT)
  assert.equal(bell.text, BELL_DOWN_TEXT)
  assert.equal(link.text, '即時通知暫時不通，新信會稍晚才到。')
  assert.doesNotMatch(link.text + link.action, /[A-Za-z]/)
  assert.deepEqual([link.place, link.level, link.priority, link.action], [bell.place, bell.level, bell.priority, bell.action])
})
