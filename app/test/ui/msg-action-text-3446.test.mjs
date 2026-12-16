import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { backend, mountPane, settle, IMG_C, FILE_A } from '../helpers/saved-loc-pane.mjs'
import { SKINS } from '../../ui/lib/settings/skin.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const page = rel => fs.readFileSync(path.join(root, 'ui/pages', rel), 'utf8')
const sheetsOf = (rel, { narrow = false } = {}) => [...page(rel).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)]
  .map(([tag]) => tag)
  .filter(tag => narrow || !/media="not all"/.test(tag))
  .map(tag => fs.readFileSync(path.join(root, 'ui/pages', path.dirname(rel), /href="([^"]+)"/.exec(tag)[1]), 'utf8'))
  .join('\n')
const px = v => Number.parseFloat(v)

const PAGES = [
  { name: '手機', css: sheetsOf('list/list.html', { narrow: true }), body: '', wrap: ['chat-stack m-chat'], phone: true },
  { name: '電腦', css: sheetsOf('list/list.html'), body: '', wrap: ['chat-stack'] },
  { name: '電腦窄版', css: sheetsOf('list/list.html', { narrow: true }), body: '', wrap: ['chat-stack m-chat'] },
  { name: '對話視窗', css: sheetsOf('chat/chat.html'), body: '', wrap: [] },
]

async function mountIn(pg, skin, { phase = null } = {}) {
  const b = backend({ phone: pg.phone === true })
  const log = [
    { k: 'them', text: '明天早上九點開會，記得帶電費單', t: 1, id: 'm1' },
    { k: 'them', text: '', t: 2, id: 'm2', photos: [IMG_C, FILE_A] },
  ]
  const extra = V => (phase ? { dictApi: { newDictation: () => ({ state: V.reactive({ phase, note: '' }), toggle: async () => {}, stop: () => {} }) } } : {})
  const m = await mountPane(b, [], { log, phone: pg.phone === true, extra })
  const doc = m.document
  doc.documentElement.dataset.skin = skin
  doc.body.className = pg.body
  const pane = m.find('.chatpane')
  let host = doc.body
  for (const cls of pg.wrap) {
    const el = doc.createElement('div')
    el.className = cls
    host.appendChild(el)
    host = el
  }
  host.appendChild(pane.parentElement)
  const style = doc.createElement('style')
  style.textContent = pg.css
  doc.head.appendChild(style)
  await settle(m)
  return { m, done: () => { style.remove(); m.unmount() } }
}

for (const pg of PAGES) for (const skin of SKINS) {
  test(`#3446 ${pg.name}・${skin}：訊息下的回覆、複製與附件下的動作，字都比訊息內文小，而且同一個大小`, async () => {
    const { m, done } = await mountIn(pg, skin)
    try {
      const cs = el => m.window.getComputedStyle(el)
      const body = m.findAll('.msg .m-body').find(e => e.textContent.includes('明天早上'))
      assert.ok(body, '找得到訊息內文')
      const bodyPx = px(cs(body).fontSize)
      const reply = m.findAll('.msg .reply-btn')
      const att = m.findAll('.msg .att-acts button')
      assert.ok(reply.length >= 2, '找得到回覆、複製')
      assert.ok(att.length >= 2, '找得到附件動作')
      const sizes = [...reply, ...att].map(e => [e.textContent.trim(), px(cs(e).fontSize)])
      for (const [label, size] of sizes) assert.ok(size < bodyPx, `「${label}」${size}px 要比內文 ${bodyPx}px 小`)
      assert.equal(new Set(sizes.map(([, s]) => s)).size, 1, `動作文字要同一個大小：${JSON.stringify(sizes)}`)
    } finally {
      done()
    }
  })
}

const PHONE_PAGES = PAGES.filter(pg => pg.wrap.some(w => w.includes('m-chat')))
const DICT_BTNS = '.tool.icon.dict, .mc-dict:not(.mc-mic)'

for (const pg of PHONE_PAGES) for (const skin of SKINS) for (const [phase, word] of [['listening', '聆聽中'], ['starting', '準備中']]) {
  test(`#3446 ${pg.name}・${skin}：語音輸入${word}，按鈕只留圖示，不放「${word}」字樣`, async () => {
    const { m, done } = await mountIn(pg, skin, { phase })
    try {
      const btns = m.findAll(DICT_BTNS)
      assert.ok(btns.length >= 1, '找得到語音輸入鈕')
      for (const btn of btns) {
        assert.ok(!btn.textContent.includes(word), `按鈕裡不放「${word}」：${btn.textContent.trim()}`)
        assert.equal(btn.textContent.trim(), '', '按鈕裡沒有任何字')
        assert.ok(btn.querySelector('svg, line-icon'), '圖示還在')
        assert.ok(btn.classList.contains(phase === 'listening' ? 'rec' : 'busy'), '紅色的狀態樣式照舊')
        assert.equal(btn.getAttribute('aria-label'), '語音輸入')
      }
    } finally {
      done()
    }
  })
}

for (const pg of PHONE_PAGES) {
  test(`#3446 ${pg.name}・aero：聆聽中的麥克風鈕跟平常一樣寬，紅框照舊`, async () => {
    const idle = await mountIn(pg, 'aero', { phase: 'idle' })
    const rec = await mountIn(pg, 'aero', { phase: 'listening' })
    try {
      const box = ({ m }) => {
        const cs = m.window.getComputedStyle(m.find('.tool.icon.dict'))
        return { padL: cs.paddingLeft, padR: cs.paddingRight, minW: cs.minWidth, border: cs.borderTopColor }
      }
      const a = box(idle)
      const b = box(rec)
      assert.deepEqual([b.padL, b.padR, b.minW], [a.padL, a.padR, a.minW], '聆聽中不撐寬')
      assert.notEqual(b.border, a.border, '聆聽中的紅框還在')
    } finally {
      rec.done()
      idle.done()
    }
  })
}

const matchesAfter = (el, part) => { const t = part.trim(); if (!t.endsWith('::after')) return false; try { return el.matches(t.slice(0, -7)) } catch { return false } }
const pseudoRule = (doc, { el }) => [...doc.styleSheets].flatMap(s => [...s.cssRules]).filter(r => (r.selectorText || '').split(',').some(part => matchesAfter(el, part)))

for (const pg of PHONE_PAGES) for (const skin of SKINS) {
  test(`#3446 ${pg.name}・${skin}：動作字變小，手指可按的範圍照原本 16px 字的大小，不多佔行高`, async () => {
    const { m, done } = await mountIn(pg, skin)
    try {
      const cs = el => m.window.getComputedStyle(el)
      const reply = m.findAll('.msg .reply-btn')
      const att = m.findAll('.msg .att-acts button')
      assert.ok(reply.length >= 2 && att.length >= 2, '找得到兩排動作')
      for (const el of [...reply, ...att]) {
        const label = el.textContent.trim()
        assert.equal(el.dataset.label, label, `「${label}」要帶同字的 data-label，好用原本的字寬撐住按鈕`)
        assert.equal(cs(el).display, 'inline-flex', `「${label}」要能把撐寬的那層疊在字下面`)
        assert.equal(cs(el).flexDirection, 'column', `「${label}」撐寬的那層要疊在下面，不並排`)
        assert.equal(cs(el).boxSizing, 'border-box', `「${label}」量高度要含內距`)
        const rules = pseudoRule(m.document, { el })
        assert.ok(rules.some(r => /attr\(data-label\)/.test(r.style.content)), `「${label}」要有用 data-label 撐寬的那層`)
        const sizer = rules.find(r => /attr\(data-label\)/.test(r.style.content)).style
        assert.equal(sizer.fontSize, '16px', `「${label}」撐寬的那層要用原本的 16px`)
        assert.equal(sizer.height, '0px', `「${label}」撐寬的那層不能多佔高度`)
        assert.equal(sizer.visibility, 'hidden', `「${label}」撐寬的那層看不見`)
      }
      for (const el of reply) assert.equal(cs(el).minHeight, '24px', `「${el.textContent.trim()}」的可按高度要和原本一樣 24px`)
      for (const el of att) assert.equal(cs(el).minHeight, '32px', `「${el.textContent.trim()}」的可按高度照舊 32px`)
    } finally {
      done()
    }
  })
}

for (const pg of PAGES) for (const skin of SKINS) {
  test(`#3446 ${pg.name}・${skin}：回覆、複製與附件動作同一個顏色，中間用同一種分隔線`, async () => {
    const { m, done } = await mountIn(pg, skin)
    try {
      const cs = el => m.window.getComputedStyle(el)
      const reply = m.findAll('.msg .reply-btn')
      const att = m.findAll('.msg .att-acts button')
      assert.ok(reply.length >= 2 && att.length >= 2, '找得到兩排動作')
      const colors = [...reply, ...att].map(e => [e.textContent.trim(), cs(e).color])
      assert.equal(new Set(colors.map(([, c]) => c)).size, 1, `兩排動作要同一個顏色：${JSON.stringify(colors)}`)
      const row = reply[0].parentElement
      const kids = [...row.children]
      const between = kids.slice(kids.indexOf(reply[0]) + 1, kids.indexOf(reply[1]))
      assert.equal(between.length, 1, '回覆和複製中間要有一條分隔線')
      const sepReply = between[0]
      let sepAtt = m.find('.msg .att-acts .act-sep')
      if (!sepAtt) {
        assert.equal(att[0].parentElement.querySelectorAll('button').length, 1, '附件有兩個以上動作時中間要有分隔線')
        sepAtt = m.document.createElement('i')
        sepAtt.className = 'act-sep'
        sepAtt.textContent = '｜'
        sepAtt.setAttribute('aria-hidden', 'true')
        att[0].after(sepAtt)
      }
      assert.equal(sepReply.textContent, sepAtt.textContent, '兩排用同一個分隔符號')
      assert.equal(sepReply.getAttribute('aria-hidden'), 'true', '分隔線不唸出來')
      for (const k of ['color', 'fontSize', 'fontStyle']) assert.equal(cs(sepReply)[k], cs(sepAtt)[k], `兩排分隔線的 ${k} 要一樣`)
    } finally {
      done()
    }
  })
}
