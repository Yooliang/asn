import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnTermPaneAsk, AsnTermPrompt } from '../../ui/parts/term-dialogs.mjs'

const css = f => fs.readFileSync(new URL(`../../ui/parts/${f}`, import.meta.url), 'utf8')
const rule = (text, sel) => new RegExp(`(?:^|\\n)${sel.replace(/\./g, '\\.')}\\{([^}]*)\\}`).exec(text)?.[1] ?? ''
const LONG = "Yes, and don't ask again for npm run build:* commands in /home/demo/projects/a-rather-long-folder-name/app"
const options = [{ n: 1, label: 'Yes' }, { n: 2, label: LONG }]

test('#7167 回答夥伴的選項鈕放不下就換行、沒有空白的長字也折，不沿用共用按鈕的不換行', () => {
  for (const [file, sel] of [['ask-box.css', '.asn-btn.m-term-opt'], ['style-settings.css', '.asn-btn.opt-row-btn']]) {
    const body = rule(css(file), sel)
    assert.match(body, /(?:^|;)white-space:normal(?:;|$)/, `${file} 的 ${sel}`)
    assert.match(body, /(?:^|;)overflow-wrap:anywhere(?:;|$)/, `${file} 的 ${sel}`)
  }
  assert.match(rule(css('style-settings.css'), '.asn-btn.opt-row-btn'), /(?:^|;)max-width:100%(?:;|$)/, '終端那一排不能比框寬')
})

test('#7167 終端的兩個回答框，每一項都是共用按鈕加選項 class、文字完整', () => {
  const row = { title: 'demo', folder: 'app', adopted: false, prompt: { title: 'demo 在等你回答', text: 'npm run build', options } }
  const st = { selected: null, note: '', error: '', busy: false }
  for (const [part, props] of [[AsnTermPaneAsk, { row }], [AsnTermPrompt, { prompt: { row, pv: row.prompt }, st }]]) {
    const m = mountComponent(part, props)
    try {
      const btns = [...m.window.document.querySelectorAll('.asn-btn.opt-row-btn')]
      assert.deepEqual(btns.map(b => b.textContent.trim()), ['1. Yes', `2. ${LONG}`])
    } finally { m.unmount() }
  }
})
