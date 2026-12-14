import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import probe, { LONG_SENDER, LONG_SENDER_MSGS } from '../smoke/probes/longWord.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const read = f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

const ruleOf = (css, selector) => {
  const hit = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(m => m[1].split(',').map(s => s.trim()).includes(selector))
  assert.ok(hit, `找不到 ${selector} 的規則`)
  return hit[2]
}

test('#3785 訊息欄裡的發言者那一行可以在任何字元折行（很長的英數字名字不把對話區撐出橫捲）', () => {
  const css = read('parts/style-shell.css')
  assert.match(ruleOf(css, '.m-main'), /min-width:0/)
  for (const sel of ['.m-main>.who', '.m-main>.l-name', '.m-main>.m-dev']) assert.match(ruleOf(css, sel), /overflow-wrap:anywhere/)
})

test('#3785 折行只放在發言者那幾行，不整個訊息欄繼承（附件、引用列、動作列的版面不跟著變）', () => {
  assert.doesNotMatch(ruleOf(read('parts/style-shell.css'), '.m-main'), /overflow-wrap/)
})

test('#3785 回覆引用列的作者名字上限用固定寬（不用百分比：引用列寬跟著內容走，百分比會把摘要很短時的短名字也截掉），太長時截斷加刪節號', () => {
  const body = ruleOf(read('themes/base/group.css'), '.quote b')
  assert.match(body, /max-width:\d+(\.\d+)?em/)
  assert.doesNotMatch(body, /max-width:[^;]*%/)
  assert.match(body, /overflow:hidden/)
  assert.match(body, /text-overflow:ellipsis/)
  assert.match(body, /white-space:nowrap/)
})

test('#3785 探測用的長名字資料：發言者名字整串沒有空白，引用的作者也是它', () => {
  assert.ok(LONG_SENDER.length >= 50)
  assert.doesNotMatch(LONG_SENDER, /\s/)
  const log = roomLog(LONG_SENDER_MSGS, ['me'], [])
  const them = log.find(m => m.k === 'them' && m.who === LONG_SENDER)
  assert.ok(them, '要有一則發言者是長名字的訊息')
  const mine = log.find(m => m.k === 'me' && m.reply)
  assert.equal(mine.reply.author, LONG_SENDER)
  const short = log.find(m => m.k === 'me' && m.reply && m.reply.author === '測試機')
  assert.ok(short, '要有一則引用短名字、摘要只有一個字的回覆，量短名字不被截掉')
  assert.ok(probe.source({ longWord: { sender: LONG_SENDER } }).includes('引用列把短名字'))
})

test('#3785 電腦版清單頁 360 寬的群組，三套外觀都量對話區寬度，資料帶長名字', () => {
  const narrow = probe.scenarios.filter(s => s.page === 'pages/list/list.html' && s.width === 360)
  assert.deepEqual(narrow.map(s => s.state.skin || '').sort(), ['', 'line', 'modern'])
  for (const s of narrow) {
    assert.equal(s.probe.longWord.sender, LONG_SENDER)
    assert.equal(probe.table(s).relay_room_read.messages, LONG_SENDER_MSGS)
    assert.ok(probe.source(s.probe).includes(JSON.stringify(LONG_SENDER)))
  }
})
