import test from 'node:test'
import assert from 'node:assert/strict'
import { renderDocument, renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const rows = (text, render = renderMarkdown) => [...render(text).matchAll(/<tr>(.*?)<\/tr>/g)].map(r => [...r[1].matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(c => c[1]))

test('用半形直線畫的表格，格子裡的全形「｜」是字，後面的欄不會不見', () => {
  const t = '| 頁 | 手機 | 說明 |\n|---|---|---|\n| 設備 | 上方「設備｜帳號」切換 | 含登入清單 |'
  const want = [['頁', '手機', '說明'], ['設備', '上方「設備｜帳號」切換', '含登入清單']]
  assert.deepEqual(rows(t), want)
  assert.deepEqual(rows(t, renderDocument), want)
  assert.deepEqual(rows('| 儲存｜分享 | 有 |\n|---|---|\n| 甲 | 乙 |')[0], ['儲存｜分享', '有'])
  assert.deepEqual(rows('| 選項 |\n|---|\n| 甲｜乙 |'), [['選項'], ['甲｜乙']])
})

test('整張用全形直線打的表格照舊分欄', () => {
  assert.deepEqual(rows('成員｜手上的事\n---|---\n佩｜語音'), [['成員', '手上的事'], ['佩', '語音']])
  assert.deepEqual(rows('| 甲 | 乙 |\n|---|---|\n佩｜語音\n| 雯｜後台 |'), [['甲', '乙'], ['佩', '語音'], ['雯', '後台']])
})

test('一列比標題多幾格時，多的字併進最後一格，不會不見', () => {
  assert.deepEqual(rows('| 指令 | 用途 |\n|---|---|\n| ls | grep x | 找檔 |\n| a | b | |\n| c |'), [['指令', '用途'], ['ls', 'grep x | 找檔'], ['a', 'b'], ['c', '']])
})
