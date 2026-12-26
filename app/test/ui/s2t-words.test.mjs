import test from 'node:test'
import assert from 'node:assert/strict'
import { s2t } from '../../ui/lib/voice/stt-text.mjs'
import { LETTERS, WORDS } from '../../ui/lib/voice/s2t-words.mjs'

const same = list => { for (const s of list) assert.equal(s2t(s), s) }

test('#7596 語音輸入轉繁體：用台灣的寫法，不出現羣、爲、祕、牀、峯', () => {
  assert.equal(s2t('因为群组里的床是神秘的山峰'), '因為群組裡的床是神秘的山峰')
  same(['在群組裡說', '因為很多人', '床頭的秘密', '尖峰時間', '觀眾'])
})

test('#7596 語音輸入轉繁體：常講的句子整句都是繁體', () => {
  const pairs = {
    '这个价格准备好了吗': '這個價格準備好了嗎',
    '他说明天下午三点开会，别忘了带合约': '他說明天下午三點開會，別忘了帶合約',
    '帮我看一下这里面有几个问题': '幫我看一下這裡面有幾個問題',
    '那现在的进度到哪里了': '那現在的進度到哪裡了',
    '系统设定里的选项': '系統設定裡的選項',
    '只要有人登录就跳通知，关掉之后就不会响了': '只要有人登錄就跳通知，關掉之後就不會響了',
    '头发很长，发出去了': '頭髮很長，發出去了',
    '干净的面条': '乾淨的麵條',
    '复制之后再回复，不要重复': '複製之後再回覆，不要重複',
    '关系着后面的计划': '關係著後面的計劃',
  }
  for (const [a, b] of Object.entries(pairs)) assert.equal(s2t(a), b)
})

test('#7596 本來就是繁體的字不動：人名、地名、同一個字有兩種意思的', () => {
  same(['皇后和太后', '后里馬場', '大里和埔里的店', '周杰倫的歌', '楊雅筑說余小姐到了', '于先生', '選手表現很好', '三公里外', '公里面積', '全面包圍', '不能干擾', '茶几', '手頭拮据', '強制作用', '台北的系統', '準備和批准', '面對面說', '下面的按鈕'])
})

test('#7596 對照表每一筆都是一對一樣長、不同的字', () => {
  for (const [a, b] of WORDS) assert.equal([...a].length, [...b].length, a + b)
  for (const [a, b] of LETTERS) assert.ok([...a].length === 1 && [...b].length === 1, a + b)
  assert.ok(LETTERS.size > 70)
})
