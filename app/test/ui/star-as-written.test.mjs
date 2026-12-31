import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const asIs = s => assert.equal(renderMarkdown(s).replace(/&quot;/g, '"'), `<p>${s}</p>`)

test('中文裡的乘號照原樣，算式不會少掉星號', () => {
  for (const s of ['單價*3 + 運費*2', '寬5*高3，厚2*長7', '價格*數量*0.9', '2*(3+4)*5', '第3*4格和第5*6格']) asIs(s)
})

test('表單和註解的星號照原樣：「姓名*：」「*必填、*選填」「(*註1)」', () => {
  for (const s of ['姓名*：王小明，電話*：0912', '姓名*, 電話*, 地址', '*必填、*選填', '(*註1) 與 (*註2)', '（*註1）與（*註2）', '*.js、*.ts']) asIs(s)
})

test('真的斜體、粗體照舊', () => {
  assert.equal(renderMarkdown('這*很*重要'), '<p>這<em>很</em>重要</p>')
  assert.equal(renderMarkdown('*注意：*先存檔'), '<p><em>注意：</em>先存檔</p>')
  assert.equal(renderMarkdown('（*註*）'), '<p>（<em>註</em>）</p>')
  assert.equal(renderMarkdown('*必填、*選填*'), '<p>*必填、<em>選填</em></p>')
  assert.equal(renderMarkdown('**單價：**3 元、第2**次**3 人'), '<p><strong>單價：</strong>3 元、第2<strong>次</strong>3 人</p>')
  assert.equal(renderMarkdown('_甲、_ 乙'), '<p><em>甲、</em> 乙</p>')
})

test('一長串星號不會變慢', () => {
  const t = performance.now()
  renderMarkdown('*甲、'.repeat(5000))
  assert.ok(performance.now() - t < 1500)
})
