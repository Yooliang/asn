import test from 'node:test'
import assert from 'node:assert/strict'
import { flatMarkdownText, markdownPlainText } from '../../ui/lib/chat/markdown.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'

test('#7796 在粗體、程式碼或連結中間被截斷，也不露出符號，刪節號留著', () => {
  assert.equal(markdownPlainText('**結論：這個很長…'), '結論：這個很長…')
  assert.equal(markdownPlainText('用 `npm run…'), '用 npm run…')
  assert.equal(markdownPlainText('結論 **…'), '結論…')
  assert.equal(markdownPlainText('用 `a` 或 `…'), '用 a 或…')
  assert.equal(markdownPlainText('跑 `', { cut: true }), '跑')
  assert.equal(markdownPlainText('次方寫 `2 ** 3` 就好，後面還有…'), '次方寫 2 ** 3 就好，後面還有…')
  assert.equal(markdownPlainText('**好** - [說明](https://exa…'), '好 - 說明…')
  assert.equal(markdownPlainText(`**${'字'.repeat(2000)}**`).slice(0, 80), '字'.repeat(80))
})

test('#7796 沒被截斷的一般文字照原樣：算式、底線檔名、兩個星號都不動', () => {
  for (const s of ['2 * 3 = 6', '2 ** 3', '檔名_v2_final', '<b>x</b> & "y"', 'https://a.com/x_y_z', '---', '等一下…']) assert.equal(markdownPlainText(s), s)
})

test('#7796 群組最後一句：後台只給前 120 字，剛好切在粗體裡也不露出星號', () => {
  const last = body => roomItems([{ id: 'r1', name: '群', members: [], last_from_name: '甲', last_from_kind: 'ai', last_body: body }])[0].last
  assert.equal(last(`**${'很'.repeat(118)}`), `甲：${'很'.repeat(40)}`)
  assert.equal(last('2 ** 3'), '甲：2 ** 3')
})

test('#7796 壓成一行的表格：線和格線拿掉，程式碼裡的、跳脫的、表格前面字裡的直線留著', () => {
  assert.equal(flatMarkdownText('a|b | 欄 | 值 | | :--- | ---: | | `x` | `y|z` |'), 'a|b 欄 值 x y|z')
  assert.equal(flatMarkdownText('欄 | 值 :-:|:-: 甲 | c\\|d'), '欄 值 甲 c|d')
  assert.equal(flatMarkdownText('|欄|值| |-|-| |甲|1|'), '欄 值 甲 1')
  for (const cut of ['|-', '| :-', '|--', '|---|', '|:---|--']) assert.equal(flatMarkdownText(`比較 | 欄 | 值 | ${cut}…`), '比較 欄 值…', cut)
  for (const s of ['甲 | - | 乙', 'x || y', 'a -- b | c']) assert.equal(flatMarkdownText(s), s)
  assert.equal(flatMarkdownText('先 `ls # 列出` ## 做法'), '先 ls # 列出 做法')
})
