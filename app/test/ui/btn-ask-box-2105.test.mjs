import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { AsnAskBody, AsnAskBox } from '../../ui/parts/ask-box.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')

test('#2105 詢問框兩顆按鈕改用共用按鈕，舊 class 歸零', () => {
  for (const f of ['parts/ask-box.mjs', 'parts/ask-box.css']) {
    assert.ok(!/\b(aero-btn|m-btn|gs-btn)\b/.test(read(f)), `${f} 還有舊按鈕 class`)
  }
  const src = read('parts/ask-box.mjs')
  assert.match(src, /import \{ AsnButton, AsnNote, AsnStatus \} from '\.\.\/lib\/core\/ui-kit\.mjs'/)
  assert.match(src, /<template v-for="o in view\.opts" :key="o\.n"><asn-button class="m-term-opt"/)
  assert.match(src, /<asn-button class="asn-askbox-go" v-if="box\.open" :disabled="box\.openOff" @click="\$emit\('open'\)">/)
})

test('#2105 詢問框選項鈕：共用按鈕樣式、定位 class、按住與反灰行為不變', async () => {
  const calls = []
  const acts = {
    press: o => calls.push(['press', o.n]),
    holdStart: o => calls.push(['holdStart', o.n]),
    holdEnd: () => calls.push(['holdEnd']),
    holdKey: () => {}, holdKeyUp: () => {},
  }
  const ask = { cur: { text: '要做嗎', options: [1, 2], full: '要做嗎', complete: true }, busy: false, armed: true, error: '', waiting: false, result: null }
  const view = { opts: [{ n: 1, label: '好', hold: true, kind: 'allow' }, { n: 2, label: '不要', hold: false, kind: 'deny' }], risk: null, trunc: '', held: '' }
  const m = mountComponent(AsnAskBody, { ask, view, holding: null, acts })
  try {
    const btns = m.findAll('.m-term-opt')
    assert.equal(btns.length, 2)
    assert.ok(btns[0].classList.contains('asn-btn') && btns[0].classList.contains('m-hold'))
    assert.ok(btns[1].classList.contains('asn-btn') && btns[1].classList.contains('m-opt-deny'))
    assert.equal(btns[0].getAttribute('aria-describedby'), 'perm-hold-tip-1')
    btns[0].dispatchEvent(new m.window.Event('pointerdown', { bubbles: true }))
    btns[1].click()
    assert.deepEqual(calls, [['holdStart', 1], ['press', 2]])
  } finally { m.unmount() }
  const off = mountComponent(AsnAskBody, { ask: { ...ask, armed: false }, view, holding: null, acts })
  try {
    assert.ok(off.findAll('.m-term-opt').every(b => b.disabled), '未武裝時選項鈕反灰')
  } finally { off.unmount() }
})

test('#2105 詢問框開啟終端鈕：共用按鈕、滿寬定位 class、點擊發 open', () => {
  const m = mountComponent(AsnAskBox, { box: { tone: 'danger', title: '等待選擇', away: '', open: '開啟終端選擇', see: '' } })
  try {
    const btn = m.find('.asn-askbox-go')
    assert.ok(btn.classList.contains('asn-btn'))
    btn.click()
    assert.equal(m.emitted('open').length, 1)
  } finally { m.unmount() }
})
