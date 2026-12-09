// #2811 對話底部那一條說話時，ui.log 只記「識別鍵、樣式、優先級、字數」，不記整句。
// 為什麼：每一個走底部條的呼叫端都會被連帶寫進 ui.log，呼叫端不一定知道；整句可能帶路徑、檔名、夥伴名、別台電腦的名字，
// 而本機 ui.log 只遮 email，家目錄名、檔名、人名要到送出診斷包時才遮。畫面上與電腦的 title 照舊給使用者看完整的字。
// 兩層驗：①只跑 createBarStatus（node 就能跑），每一條會寫 log 的路徑都餵帶個資的字；②掛真的 ChatPane，別台電腦連過來的那一條（名字是別台的設備名）。
// ui.log 走真的 installUiLog，收到的行就是會寫進 ui.log 的內容。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { BAR_PRIORITY, createBarStatus } from '../../ui/lib/status/bar-status.mjs'
import { installUiLog } from '../../ui/lib/core/ui-log.mjs'

// 個資的特徵：家目錄名、完整路徑、檔名、夥伴名、別台電腦的名字與指紋
const PII = ['王小明', 'Users', 'C:\\', '十二月電費單', '小花', 'DESKTOP-WANG', '1a2b3c4d']
const leaks = s => PII.filter(b => s.includes(b))

// ① 只跑 createBarStatus ------------------------------------------------------------
async function uiLogOf(run) {
  const sent = []
  const fake = { info() {}, warn() {}, error() {} }
  const ul = installUiLog({ invoke: async (cmd, args) => { sent.push([cmd, args]) }, target: fake, setTimer: () => 1, now: () => new Date('2026-12-06T10:00:00Z') })
  run(fake)
  await ul.flush()
  return sent.filter(([cmd]) => cmd === 'ui_log').flatMap(([, a]) => a.lines)
}

const SAYS = [
  { name: '失敗（路徑含家目錄名與檔名）', o: { key: 'save', tone: 'fail', text: '沒有存好：C:\\Users\\王小明\\Documents\\十二月電費單.xlsx 已被別的程式開著', priority: BAR_PRIORITY.failure } },
  { name: '進度（夥伴名）', o: { key: 'op', tone: 'working', text: '正在請 小花 接手…', priority: BAR_PRIORITY.progress, seconds: 0 } },
  { name: '別台電腦（設備名與指紋、固定尾巴）', o: { key: 'viewed', tone: 'danger', text: 'DESKTOP-WANG（指紋 1a2b3c4d） 正在遠端操控', tail: '正在遠端操控', priority: BAR_PRIORITY.beingViewed, seconds: 0 } },
  { name: '一般訊息', o: { key: 'jump', text: '找不到 王小明 說的那一則', priority: BAR_PRIORITY.other } },
]

for (const s of SAYS) {
  test(`#2811 ${s.name}：條上照樣顯示整句，ui.log 只記識別鍵、樣式、優先級、字數`, async () => {
    const lines = await uiLogOf(fake => {
      const bar = createBarStatus({ log: (...a) => fake.info(...a) })
      bar.show(s.o)
      assert.equal(bar.current().text, s.o.text, '畫面（與電腦的 title）仍是完整的字')
      assert.equal(bar.current().title, s.o.text)
    })
    assert.equal(lines.length, 1, `說一則就一行：${JSON.stringify(lines)}`)
    assert.match(lines[0], new RegExp(`對話底部： 識別鍵=${s.o.key} 樣式=${s.o.tone ?? 'plain'} 優先級=\\d+ 字數=${[...s.o.text].length}$`))   // 沒給樣式＝一般（plain）
    assert.deepEqual(leaks(lines[0]), [], `ui.log 的行裡不能有個資：${lines[0]}`)
  })
}

test('#2811 另外幾條會寫 log 的路徑（不認得的樣式、優先級與秒數不合法、固定頭尾對不上、沒有識別鍵）也不帶出整句或頭尾原文', async () => {
  const head = '小花的前綴', tail = 'DESKTOP-WANG 的尾巴'
  const lines = await uiLogOf(fake => {
    const bar = createBarStatus({ log: (...a) => fake.info(...a) })
    bar.show({ key: 'a', text: '小花 的樣式不認得', tone: 'nonsense' })
    bar.show({ key: 'b', text: '王小明 的優先級不合法', priority: 400, seconds: -5 })
    bar.show({ key: 'c', text: '王小明 的頭尾對不上', head, tail })
    bar.show({ text: '十二月電費單.xlsx 沒有識別鍵' })
  })
  assert.ok(lines.length >= 7, `每條路徑都有記：${JSON.stringify(lines)}`)
  for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有個資：${l}`)
  assert.ok(lines.some(l => l.includes('固定頭尾跟整句對不上') && l.includes(`頭 ${[...head].length} 字、尾 ${[...tail].length} 字`)), '頭尾只記字數')
  assert.ok(lines.some(l => l.includes('沒有識別鍵，這則不上條')), '沒有識別鍵照舊提醒')
})

// ② 掛真的 ChatPane：別台電腦連過來的那一條 ----------------------------------------------
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const PID = 'p_' + 'a'.repeat(20)
const F = (o = {}) => ({ id: 'M1/' + PID, node: 'M1', agent: 'a', nick: 'asn阿藍', engine: 'claude', status: 'idle', partnerId: PID, ...o })
const V = (o = {}) => ({ id: 'v1', who: 'DESKTOP-WANG（指紋 1a2b3c4d）', window: 'asn阿藍', input: false, partnerId: PID, ...o })
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs }) } }

// 把 console.info 的 [ASN] 行經真的 installUiLog 交給假的 ui_log 指令，回收到的行；順便回條上的字
async function paneRun(viewed) {
  const sent = []
  const real = { info: console.info, warn: console.warn, error: console.error }
  console.info = () => {}   // 先換成靜音的：installUiLog 會包住它，測試輸出才不會被 [ASN] 行洗版
  const ul = installUiLog({ invoke: async (cmd, args) => { sent.push([cmd, args]) }, target: console, setTimer: () => 1, now: () => new Date('2026-12-06T10:00:00Z') })
  let m = null, text = ''
  try {
    m = mountComponent(Shell, Vue => Vue.reactive({ friend: F(), log: [], noBar: true, beingViewed: viewed }))
    await settle(m)
    text = (m.find('.typing')?.textContent ?? '').replace(/\s+/g, ' ').trim()
    await ul.flush()
  } finally { Object.assign(console, real); m?.unmount() }
  return { text, lines: sent.filter(([cmd]) => cmd === 'ui_log').flatMap(([, a]) => a.lines) }
}

test('#2811 掛真的 ChatPane：別台電腦（設備名與指紋）連過來，條上照樣寫「{名} 正在遠端操控」，ui.log 沒有設備名、沒有指紋，只記是「viewed」這一則', async () => {
  const { text, lines } = await paneRun([V({ input: true })])
  assert.equal(text, 'DESKTOP-WANG（指紋 1a2b3c4d） 正在遠端操控', `條上的字不變：${text}`)
  const bar = lines.filter(l => l.includes('對話底部：'))
  assert.ok(bar.some(l => /識別鍵=viewed 樣式=danger 優先級=\d+ 字數=\d+$/.test(l)), `條說話只記是哪一則：${JSON.stringify(lines)}`)
  for (const l of lines) assert.deepEqual(leaks(l), [], `ui.log 的行裡不能有設備名或指紋：${l}`)
})
