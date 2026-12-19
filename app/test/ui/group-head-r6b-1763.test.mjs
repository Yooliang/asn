import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnGroupHead } from '../../ui/parts/group-head.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('_r6b_1763_守門_名單頁不再自刻分組標頭按鈕', () => {
  const html = read('ui/pages/list/list.html')
  assert.doesNotMatch(html, /<button class="g-head"/)
  assert.doesNotMatch(html, /class="box"/)
  assert.match(html, /<asn-group-head /)
  assert.match(read('ui/pages/list/list.js'), /app\.component\('asn-group-head', AsnGroupHead\)/)
})

test('_r6b_1763_元件_展開顯示減號_摺疊顯示加號_標題字_aria-expanded 與摺疊相反', () => {
  const open = mountComponent(AsnGroupHead, { heading: '辦公室電腦', collapsed: false })
  const b1 = open.find('button.g-head')
  assert.ok(!!b1)
  assert.equal(open.find('.box').textContent, '−')
  assert.ok(b1.textContent.includes('辦公室電腦'))
  assert.equal(b1.getAttribute('aria-expanded'), 'true')
  open.unmount()
  const shut = mountComponent(AsnGroupHead, { heading: '小甲的組', collapsed: true })
  assert.equal(shut.find('.box').textContent, '+')
  assert.equal(shut.find('button.g-head').getAttribute('aria-expanded'), 'false')
  shut.unmount()
})

test('_r6b_1763_元件_點擊送出 toggle_預設槽內容出現在標題後', async () => {
  const m = mountComponent(AsnGroupHead, { heading: '小甲' }, { slots: { default: () => '有新版' } })
  const root = m.find('button.g-head')
  assert.ok(root.textContent.includes('有新版'))
  assert.ok(root.textContent.indexOf('小甲') < root.textContent.indexOf('有新版'))
  await m.trigger(root, 'click')
  assert.deepEqual(m.emitted('toggle'), [[]])
  m.unmount()
})
