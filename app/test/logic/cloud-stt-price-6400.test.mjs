import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const doc = fs.readFileSync(new URL('../../../docs/design/CLOUD-STT.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const from = doc.indexOf('\n## 七、價格\n')
const price = doc.slice(from, doc.indexOf('\n## ', from + 5))
const rowsUnder = heading => {
  const lines = price.split('\n')
  const at = lines.indexOf(heading)
  assert.ok(at >= 0, `價格那一節少了「${heading}」`)
  const rows = []
  for (let i = lines.findIndex((l, n) => n > at && l.startsWith('|')); lines[i]?.startsWith('|'); i++) rows.push(lines[i].replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim()))
  return { head: rows[0], rows: rows.slice(2) }
}
const OFFICIAL = {
  OpenAI: ['developers.openai.com'],
  ElevenLabs: ['elevenlabs.io'],
  Deepgram: ['deepgram.com', 'developers.deepgram.com'],
  Google: ['cloud.google.com', 'docs.cloud.google.com'],
}
const linksOf = s => [...s.matchAll(/\]\((https?:[^)\s]+)\)/g)].map(m => new URL(m[1]))
const NOT_WRITTEN = '官方沒寫'

test('#6400 五項各一列，每一格都有那一家的官方連結或寫「官方沒寫」', () => {
  assert.ok(from > 0, '文件少了「七、價格」')
  const main = rowsUnder('### 五項對照')
  assert.deepEqual(main.rows.map(r => r[0]), ['OpenAI gpt-4o-mini-transcribe', 'OpenAI gpt-4o-transcribe', 'ElevenLabs Scribe（即時）', 'Deepgram Nova-3 串流（多語）', 'Google Speech-to-Text V2（Chirp）'])
  const next = rowsUnder('### OpenAI 的兩個接替型號')
  assert.deepEqual(next.head, main.head)
  for (const r of [...main.rows, ...next.rows]) {
    assert.equal(r.length, main.head.length, `「${r[0]}」的欄數不對`)
    const hosts = OFFICIAL[r[0].split(' ')[0]]
    r.slice(1).forEach((cell, i) => {
      const links = linksOf(cell)
      assert.ok(links.length > 0 || cell.includes(NOT_WRITTEN), `「${r[0]}」的「${main.head[i + 1]}」沒有官方來源，也沒寫「${NOT_WRITTEN}」：${cell}`)
      for (const u of links) assert.ok(u.protocol === 'https:' && hosts.includes(u.hostname), `「${r[0]}」引用了不是官方的網址：${u.href}`)
    })
  }
})

test('#6400 Deepgram 多語的中文寫法前後一致：普通話只有簡體、另有粵語繁體、沒有台灣繁體', () => {
  const cell = rowsUnder('### 五項對照').rows.find(r => r[0].startsWith('Deepgram')).at(-1)
  const diff = rowsUnder('### 跟母單留言不一樣的地方').rows.find(r => r[0] === 'Deepgram 中英切換')[2]
  for (const text of [cell, diff]) for (const word of ['普通話', '簡體', '粵語繁體', '沒有台灣繁體']) assert.ok(text.replaceAll('*', '').includes(word), `少了「${word}」：${text}`)
  assert.doesNotMatch(price, /中文只有簡體|官方只列簡體/)
})

test('#6400 價格那一節寫了查的日期，全部連結都是官方網站', () => {
  assert.match(price, /\*\*查的日期：\d{4}-\d{2}-\d{2}。\*\*/)
  const ok = new Set(Object.values(OFFICIAL).flat())
  const links = linksOf(price)
  assert.ok(links.length >= 20, `只讀到 ${links.length} 個連結`)
  assert.deepEqual(links.filter(u => !ok.has(u.hostname)).map(u => u.href), [])
})

test('#6400 每月 15 小時的金額跟對照表的單價對得上', () => {
  const cells = Object.fromEntries([...rowsUnder('### 五項對照').rows, ...rowsUnder('### OpenAI 的兩個接替型號').rows].map(r => [r[0], r]))
  const num = (s, re) => Number(s.match(re)?.[1])
  const eleven = cells['ElevenLabs Scribe（即時）'], deep = cells['Deepgram Nova-3 串流（多語）']
  const first = /^\[([\d.]+)\]/
  const perMin = {
    'OpenAI gpt-transcribe': [num(cells['OpenAI gpt-transcribe'][1], first)],
    'OpenAI gpt-live-transcribe': [num(cells['OpenAI gpt-live-transcribe'][1], first)],
    'ElevenLabs Scribe v3 Live': [num(eleven[1], /每小時 ([\d.]+)/) / 60, num(eleven[2], /每小時 ([\d.]+)/) / 60],
    'Deepgram Nova-3 多語（促銷價）': [num(deep[1], first), num(deep[2], /每分鐘 ([\d.]+)/)],
    'Deepgram Nova-3 多語（原價）': [num(deep[1], /原價 ([\d.]+)/), num(deep[2], /每分鐘 ([\d.]+)/)],
    'Google Speech-to-Text V2': [num(cells['Google Speech-to-Text V2（Chirp）'][1], first)],
  }
  const { rows } = rowsUnder('### 每月 15 小時要多少')
  assert.deepEqual(rows.map(r => r[0]), Object.keys(perMin))
  for (const [name, each, month, withHints] of rows) {
    const [base, hint] = perMin[name]
    assert.ok(base > 0, `「${name}」的單價讀不到`)
    assert.ok(Math.abs(Number(each) - base) < 0.0001, `「${name}」每分鐘寫 ${each}，對照表是 ${base}`)
    assert.equal(month, (base * 900).toFixed(2), `「${name}」每月`)
    if (hint) assert.equal(withHints, ((base + hint) * 900).toFixed(2), `「${name}」加上關鍵詞提示`)
    else assert.ok(withHints.includes(NOT_WRITTEN), `「${name}」沒有關鍵詞價格要寫「${NOT_WRITTEN}」`)
  }
})
