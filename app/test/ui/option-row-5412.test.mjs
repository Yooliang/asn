import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnOptionRow } from '../../ui/parts/option-row.mjs'
import { AsnTermPaneAsk, AsnTermPrompt } from '../../ui/parts/term-dialogs.mjs'

const options = [{ n: 1, label: '允許' }, { n: 2, label: '不允許' }]
const btns = m => [...m.document.body.querySelectorAll('.opt-row-btn')]

test('#5412 選項列：照「編號. 文字」畫出每個選項，點了只回報編號', async () => {
  const m = mountComponent(AsnOptionRow, { options })
  try {
    assert.deepEqual(btns(m).map(b => b.textContent.trim()), ['1. 允許', '2. 不允許'])
    await m.trigger(btns(m)[1], 'click')
    assert.deepEqual(m.emitted('pick'), [[2]])
  } finally { m.unmount() }
})

test('#5412 選項列：沒給選取就沒有按下狀態；給了才標出選中那一個；停用時全部不能點', async () => {
  const plain = mountComponent(AsnOptionRow, { options })
  try { assert.ok(btns(plain).every(b => !b.hasAttribute('aria-pressed') && !b.classList.contains('on'))) } finally { plain.unmount() }
  const picked = mountComponent(AsnOptionRow, { options, selected: 2, stacked: true })
  try {
    assert.deepEqual(btns(picked).map(b => b.getAttribute('aria-pressed')), ['false', 'true'])
    assert.deepEqual(btns(picked).map(b => b.classList.contains('on')), [false, true])
    assert.equal(picked.document.body.querySelector('.opt-row--stacked').getAttribute('aria-label'), '選項')
  } finally { picked.unmount() }
  const off = mountComponent(AsnOptionRow, { options, disabled: true })
  try {
    assert.ok(btns(off).every(b => b.disabled))
    await off.trigger(btns(off)[0], 'click')
    assert.equal(off.emitted('pick').length, 0)
  } finally { off.unmount() }
})

test('#5412 窗格提問用選項列：點一下就代答那一項，忙碌時全鎖', async () => {
  const row = { id: '4', adopted: false, prompt: { title: '要繼續嗎？', text: 'npm test', options } }
  const m = mountComponent(AsnTermPaneAsk, { row })
  try {
    assert.ok(m.document.body.querySelector('.asn-actions.opt-row'))
    await m.trigger(btns(m)[0], 'click')
    assert.deepEqual(m.emitted('answer'), [[1]])
    assert.equal(m.emitted('pick').length, 0)
  } finally { m.unmount() }
  const busy = mountComponent(AsnTermPaneAsk, { row, busy: true })
  try { assert.ok(btns(busy).every(b => b.disabled)) } finally { busy.unmount() }
})

test('#5412 對話框用選項列：點選項只發 pick、不直接送出', async () => {
  const prompt = { row: { id: 't1', title: '資料清洗', folder: 'proj' }, pv: { title: '要執行嗎？', text: 'npm test', options } }
  const m = mountComponent(AsnTermPrompt, { prompt, st: { selected: 1, busy: false, error: '', note: '' }, will: '' })
  try {
    assert.deepEqual(btns(m).map(b => b.getAttribute('aria-pressed')), ['true', 'false'])
    await m.trigger(btns(m)[1], 'click')
    assert.deepEqual([m.emitted('pick'), m.emitted('confirm').length], [[[2]], 0])
  } finally { m.unmount() }
})

test('#5412 舊的自刻選項樣式與類別已刪', () => {
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  for (const f of ['parts/style-settings.css', 'themes/base/shared-look.css', 'parts/term-dialogs.mjs']) assert.ok(!/\.term-opt(?![\w-])|term-options|class="term-opt"/.test(read(f)), `${f} 不該再有 term-opt`)
})
