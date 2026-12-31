import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'

const show = s => renderMarkdown(s).replace(/<br>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
const same = list => { for (const s of list) assert.equal(show(s), s) }

test('Windows 路徑照原樣顯示，反斜線一個都不少', () => {
  same([
    'C:\\Users\\it\\.claude\\settings.json',
    '設定在C:\\Users\\it\\.asn，改完重開',
    'D:\\報表\\_2026\\#1.xlsx',
    '\\\\nas\\共用\\(舊)\\a.txt',
    '%USERPROFILE%\\.asn\\log',
    '$env:APPDATA\\.asn 和 $HOME\\.ssh',
    '~\\.claude\\ 和 .\\_tmp\\a 和 ..\\-old',
    'C:\\Program Files (x86)\\.tool\\a.exe 裝好了',
    'app\\.env',
  ])
})

test('#7917 復發：路徑前面緊接中文、或中間有空格再接星號、底線、中文時也照原樣', () => {
  same([
    'C:\\Program Files (x86)\\*.exe',
    'C:\\Program Files\\_old\\a.txt',
    'C:\\Users\\王 小明\\.claude',
    '請開\\\\nas\\共用\\a.txt',
    '在%APPDATA%\\.asn',
    '在~\\.ssh',
    '放到 C:\\a b\\*\\c 和 C:\\a b\\_x.txt',
  ])
  assert.equal(show('C:\\a 說明\\*不是\\*'), 'C:\\a 說明*不是*')
  assert.equal(show('C:\\a b\\_重點\\_'), 'C:\\a b_重點_')
  assert.equal(show('中文\\*星\\* 和\\_底線 和\\\\不是'), '中文*星* 和_底線 和\\不是')
})

test('路徑裡的括號、星號、底線不變成表情、粗體、斜體', () => {
  same(['D:\\(備份)\\a', 'C:\\(Y)\\a', 'C:\\src\\**\\*.js', 'C:\\**\\_a 和 D:\\**\\_b', '搬 C:\\a\\*.txt 到 D:\\b\\*.txt', 'C:\\a\\__x__\\b'])
  assert.doesNotMatch(renderMarkdown('D:\\(備份)\\a'), /emo/)
})

test('路徑外面的排版照舊：粗體、連結、表格、網址', () => {
  assert.equal(renderMarkdown('**C:\\a\\.b** 好'), '<p><strong>C:\\a\\.b</strong> 好</p>')
  assert.equal(renderMarkdown('C:\\a**粗**'), '<p>C:\\a<strong>粗</strong></p>')
  assert.equal(renderMarkdown('~~C:\\a\\.b~~'), '<p><del>C:\\a\\.b</del></p>')
  assert.match(renderMarkdown('[C:\\a\\.b](https://a.tw/x)'), /<a href="https:\/\/a\.tw\/x"[^>]*>C:\\a\\\.b<\/a>/)
  assert.match(renderMarkdown('C:\\a[說明](https://a.tw/x)'), /<p>C:\\a<a href="https:\/\/a\.tw\/x"[^>]*>說明<\/a>/)
  assert.match(renderMarkdown('C:\\a,https://a.tw/x'), /<a href="https:\/\/a\.tw\/x"/)
  assert.match(renderMarkdown('| 甲 | 乙 |\n|---|---|\n| C:\\a\\.b | 好 |'), /<td>C:\\a\\\.b<\/td><td>好<\/td>/)
})

test('不是路徑的反斜線照舊是跳脫；路徑寫成雙反斜線照舊顯示一個', () => {
  assert.equal(show('\\*不是斜體\\*'), '*不是斜體*')
  assert.equal(show('foo\\_bar 1\\*2 3\\. 項'), 'foo_bar 1*2 3. 項')
  assert.equal(show('第1\\.a 項'), '第1.a 項')
  assert.equal(show('結束.\\*註 100%\\*'), '結束.*註 100%*')
  assert.equal(show('C:\\\\Users\\\\it\\\\my\\_name'), 'C:\\Users\\it\\my_name')
  assert.equal(show('\\\\\\\\nas\\\\share'), '\\\\nas\\share')
})

test('路徑裡的特殊字有跳脫；選項代號後面的星號照舊是跳脫', () => {
  assert.equal(renderMarkdown(`C:\\a&b\\it's`), '<p>C:\\a&amp;b\\it&#39;s</p>')
  assert.equal(show('選項A:\\*必填\\*'), '選項A:*必填*')
  assert.equal(show('C:\\*.txt 和 C:\\[舊]\\a'), 'C:\\*.txt 和 C:\\[舊]\\a')
})

test('程式裡的 __init__ 這類名字照原樣，__重點__ 照舊是粗體', () => {
  same(['__init__.py 和 app/__init__.py', '跑 __tests__ 裡的', '__enter__() 會先跑', 'src/__helpers__/a.js', '看 src/__helpers__ 裡的', '__my_plugin__/index.js', 'super().__init__()'])
  assert.equal(renderMarkdown('__重點__ __note__'), '<p><strong>重點</strong> <strong>note</strong></p>')
  assert.equal(renderMarkdown('這是 __note__.'), '<p>這是 <strong>note</strong>.</p>')
})

test('貼上的程式碼縮排、對齊用的空格留著，不擠成一格', () => {
  const code = 'def total(rows):\n    s = 0\n    return s'
  assert.equal(renderMarkdown(code), `<p>${code.replace(/\n/g, '<br>')}</p>`)
  const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
  assert.match(css, /^\.m-body\.md-on :is\(p,li\)\{white-space:pre-wrap\}$/m)
  assert.doesNotMatch(renderMarkdown('1. 甲\n   - 乙\n2. 丙\n\n   丁'), /[ \n](?=<)|(?<=>)[ \n]/, '清單標籤之間不能有空白，不然會多出空行')
})

test('iOS 16.4 以前的 Safari 讀得進來：不用往前看的寫法', () => {
  for (const f of ['literal-names.mjs', 'markdown.mjs', 'text.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(`../../ui/lib/chat/${f}`, import.meta.url), 'utf8'), /\(\?<[=!]/, f)
})

test('很長、一直重複的內容不會卡住畫面', () => {
  for (const s of ['C:\\ a b c d ', '\\\\a', '%a', '__a_', 'C:\\**', '~\\', ' (x86)', 'C:\\a b c d e f ', '請開\\\\nas\\ 王 小明 ', '在~\\王 a '].map(x => x.repeat(4000).slice(0, 50000)))  {
    const t = performance.now()
    renderMarkdown(s)
    assert.ok(performance.now() - t < 1500, `${s.slice(0, 12)} 花了 ${Math.round(performance.now() - t)} 毫秒`)
  }
})
