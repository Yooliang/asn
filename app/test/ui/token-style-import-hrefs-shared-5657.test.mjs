import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { styleImportHrefs } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 styleImportHrefs 共用出口：挑 style 內 @import 的 url 與字串形，與原本地版等價', () => {
  assert.deepEqual(styleImportHrefs('<style>@import url("a.css");@import \'b.css\';</style>'), ['a.css', 'b.css'])
  assert.deepEqual(styleImportHrefs('<style>@import url( c.css )</style>'), ['c.css'])
  assert.deepEqual(styleImportHrefs(String.raw`<style>@\69 mport 'e.css';</style>`), ['e.css'])
  assert.deepEqual(styleImportHrefs('<style>.a{color:red}@import "late.css"</style>'), ['late.css'])
})

test('#5657 styleImportHrefs 共用出口：註解、script 與 CSS 註解內的假 @import 不挑', () => {
  assert.deepEqual(styleImportHrefs('<!--<style>@import "x.css"</style>--><style>@import url(d.css)</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<script><style>@import "x.css"</style></script><style>/*@import "y.css"*/@import "f.css"</style>'), ['f.css'])
  assert.deepEqual(styleImportHrefs('<p>@import "no.css"</p>'), [])
  assert.deepEqual(styleImportHrefs('<svg><style><![CDATA[@import "cdata.css";]]></style></svg>'), ['cdata.css'], 'CDATA 包住的 style @import 要挑得到，group／shared-look 原本地版有這一形')
  assert.deepEqual(styleImportHrefs('<![CDATA[<style>@import "x.css"</style>]]><style>@import "d.css"</style>'), ['d.css'], 'CDATA 內整段 style 是假的，不挑')
  assert.deepEqual(styleImportHrefs('<plaintext><style>@import "x.css"</style>'), [], 'plaintext 之後的 style 是假的，不挑')
  assert.deepEqual(styleImportHrefs('<style-x>@import "x.css"</style-x>'), [], 'style-x 不是 style，不挑')
  assert.deepEqual(styleImportHrefs('<style>@\u0001import "x.css";</style>'), [], '@ 與 import 之間夾控制字元不是匯入，不挑')
  assert.deepEqual(styleImportHrefs('<select><style>@import "x.css"</style></select><style>@import "d.css"</style>'), ['d.css'], 'select 內的 style 是假的，不挑')
  assert.deepEqual(styleImportHrefs('<!x <style>@import "x.css"</style>'), [], '假註解吞掉緊接的 style 標籤，不挑')
  assert.deepEqual(styleImportHrefs('<?x <style>@import "x.css"</style>'), [], '處理指令形假註解吞掉緊接的 style 標籤，不挑')
  assert.deepEqual(styleImportHrefs('<![CDATA[<style>@import "x.css"</style>'), [], '未閉合 CDATA 在 HTML 內容是假註解，吞掉緊接的 style 標籤，不挑')
  assert.deepEqual(styleImportHrefs('<!DOCTYPE html><?php ?><style>@import "d.css"</style>'), ['d.css'], 'doctype 與處理指令之後的真 style 要挑得到')
  assert.deepEqual(styleImportHrefs('<style><?x>@import "x.css"</style>'), [], 'style 原始文字內的 <?x> 是 CSS 文字、不是假註解，剝掉會把不會生效的 @import 變真，不挑')
  assert.deepEqual(styleImportHrefs('<style><!x>@import "x.css"</style>'), [], 'style 原始文字內的 <!x> 是 CSS 文字，不挑')
  assert.deepEqual(styleImportHrefs('<style>a{}</ >@import "x.css"</style>'), [], 'style 原始文字內的 </ 非字母形是 CSS 文字，不挑')
  assert.deepEqual(styleImportHrefs('<style><?x>@import "x.css"'), [], '未閉合 style 原始文字內的 <?x> 一樣不剝，不挑')
  assert.deepEqual(styleImportHrefs('<!x><style>@import "d.css"</style>'), ['d.css'], '已閉合的假註解之後的真 style 要挑得到')
  assert.deepEqual(styleImportHrefs('<div title="<style>"></div><style>@import "d.css"</style>'), ['d.css'], '屬性值裡的假 style 不算，後面的真 style 要挑得到')
  assert.deepEqual(styleImportHrefs('<div a=x"><style>@import "d.css"</style><p title="z">x"<span>'), ['d.css'], '未加引號屬性值裡的引號是普通字元、標籤在 > 結束，後面的真 style 要挑得到')
  assert.deepEqual(styleImportHrefs('<div/title="<style>@import \'x.css\'</style>">'), [], '標籤名後游離 / 後的屬性值裡假 style 不挑')
  assert.deepEqual(styleImportHrefs('<div / title="<style>@import \'x.css\'</style>">'), [], '屬性間游離 / 後的屬性值裡假 style 不挑')
  assert.deepEqual(styleImportHrefs('<div a/b="<style>@import \'x.css\'</style>">'), [], '屬性名後游離 / 後的屬性值裡假 style 不挑')
  assert.deepEqual(styleImportHrefs('<div =title="<style>@import \'x.css\'</style>">'), [], '= 開頭屬性名的屬性值裡假 style 不挑')
  assert.deepEqual(styleImportHrefs('<style a=x">@import "d.css";</style>'), ['d.css'], 'style 未加引號屬性值裡的引號不吞 style 內容')
  assert.deepEqual(styleImportHrefs("<style a=x'>@import 'd.css';</style>"), ['d.css'], 'style 未加引號屬性值裡的單引號不吞 style 內容')
  assert.deepEqual(styleImportHrefs('<style>@import "d.css"</style a=x"><style>@import "e.css"</style>'), ['d.css', 'e.css'], 'style 結束標籤未加引號屬性值裡的引號不吞後面的真 style')
  assert.deepEqual(styleImportHrefs('<script a=x"><style>@import "x.css"</style></script>'), [], 'script 未加引號屬性值裡的引號不讓假 style 漏出來')
  assert.deepEqual(styleImportHrefs('<textarea a=x"><style>@import "x.css"</style></textarea>'), [], 'textarea 未加引號屬性值裡的引號不讓假 style 漏出來')
  assert.deepEqual(styleImportHrefs('<title a=x"><style>@import "x.css"</style></title>'), [], 'title 未加引號屬性值裡的引號不讓假 style 漏出來')
  assert.deepEqual(styleImportHrefs('<template a=x"><style>@import "x.css"</style></template>'), [], 'template 未加引號屬性值裡的引號不讓假 style 漏出來')
  assert.deepEqual(styleImportHrefs('<plaintext a=x"><style>@import "x.css"</style>'), [], 'plaintext 未加引號屬性值裡的引號不讓假 style 漏出來')
  assert.deepEqual(styleImportHrefs('<style / >@import "d.css"</style>'), ['d.css'], 'style 游離斜線後空白仍是真 style')
  assert.deepEqual(styleImportHrefs('<style a=x / >@import "d.css"</style>'), ['d.css'], 'style 屬性後游離斜線加空白仍是真 style')
  assert.deepEqual(styleImportHrefs('<script / ><style>@import "x.css"</style></script>'), [], 'script 游離斜線後空白仍是 script、假 style 不挑')
  assert.deepEqual(styleImportHrefs('<style>@import "d.css";</style / ><style>@import "e.css";</style>'), ['d.css', 'e.css'], 'style 結束標籤游離斜線後空白不吞下一張真 style')
  assert.deepEqual(styleImportHrefs('<style a=\'>@import "x.css";\'>a{}</style>'), [], '單引號屬性值裡的 @import 是屬性文字，不挑')
  assert.deepEqual(styleImportHrefs('<noscript><style>@import "x.css"</style></noscript>'), [], 'noscript 內的 style 不挑')
})

test('#5657 styleImportHrefs 共用出口：屬性很多、標籤沒收尾時不會指數回溯', () => {
  const finish = html => vm.runInNewContext('scan(html)', { scan: styleImportHrefs, html }, { timeout: 20000 })
  const openings = ['<div', '<div a="b>c"', "<div a='b>c'", '<plaintext', '<script', '<script></script', '<style', '<style>a{}</style']
  const attrs = [' a = b', ' a = "b"', " a = 'b'", ' a="b>c"d', ' a=bcd', ' =a', ' a /']
  for (const opening of openings) for (const attr of attrs) for (const count of [30, 3000]) {
    const label = opening + attr + ' × ' + count
    assert.doesNotThrow(() => finish(opening + attr.repeat(count)), label + ' 沒收尾要跑得完')
  }
  for (const unclosed of ['<div a=b ', '<style ', '<script a=b ', '<div a="b" ']) assert.doesNotThrow(() => finish(unclosed.repeat(48000)), unclosed + '× 48000 整份沒有 > 要跑得完')
  for (const attr of attrs) {
    const html = '<div' + attr.repeat(3000) + '><style' + attr.repeat(3000) + '>@import "d.css"</style' + attr.repeat(3000) + '><style>@import "e.css"</style>'
    assert.deepEqual([...finish(html)], ['d.css', 'e.css'], attr + ' × 3000 收尾後真 style 要挑得到')
  }
})

test('#5657 styleImportHrefs 共用出口：標籤在哪裡收尾照 HTML 規格，引號值裡的 > 不算、引號後可以直接接下一個屬性', () => {
  assert.deepEqual(styleImportHrefs('<style a="b>c"d>@import "x.css"</style>'), ['x.css'])
  assert.deepEqual(styleImportHrefs('<style a="x"b="y>z">@import "line.css"</style>'), ['line.css'])
  assert.deepEqual(styleImportHrefs('<style media="all"title=\'a>b\'>@import url(line.css)</style>'), ['line.css'])
  assert.deepEqual(styleImportHrefs('<style a = "b>c">@import "d.css"</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<div a="b>c"d><style>@import "d.css"</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<div a="x"b="<style>@import \'x.css\'</style>">'), [], '直接接上的下一個屬性值裡假 style 不挑')
  assert.deepEqual(styleImportHrefs('<style a=>@import "d.css"</style>'), ['d.css'], '= 後面直接 > 是空值、標籤在這裡收尾')
  assert.deepEqual(styleImportHrefs('<style a="b">@import "d.css"'), ['d.css'], 'style 沒有結束標籤時內容到檔尾')
  assert.deepEqual(styleImportHrefs('<style a=">@import url(d.css);" b'), [], '標籤到檔尾都沒收尾，瀏覽器整段丟掉')
  assert.deepEqual(styleImportHrefs('<div a=\u3000"><style>@import "d.css"</style>'), ['d.css'], '全形空白不是 HTML 空白，後面的引號是未加引號值的一部分')
})

test('#5657 styleImportHrefs 共用出口：從頭依序切標籤，屬性值、script 與 style 內容裡的標籤字樣不影響外面', () => {
  assert.deepEqual(styleImportHrefs('<div title="<script>"></div><style>@import "d.css"</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<div title="<!--"></div><style>@import "d.css"</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<script>const a = "<!--"</script><style>@import "d.css"</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<style><!-- @import "d.css"; --></style>'), ['d.css'], 'style 內容裡的 <!-- 是 CSS 文字、@import 會生效')
  assert.deepEqual(styleImportHrefs('<!-- > <style>@import "x.css"</style> --><style>@import "d.css"</style>'), ['d.css'], '註解裡的 > 不讓註解提早結束')
  assert.deepEqual(styleImportHrefs('<style>/*<script>*/@import "d.css"</style>'), ['d.css'])
})

test('#5657 styleImportHrefs 已遷十二支守門走共用出口、本地定義不再存在', () => {
  const names = ['token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-chat-media-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-mobile-page-2105', 'token-radius-update-panel-2105', 'token-radius-style-base-2105', 'token-radius-group-2105', 'token-radius-shared-look-2105', 'token-radius-parts-2105', 'token-radius-skin-common-2105']
  assert.equal(names.length, 12)
  assert.equal(new Set(names).size, names.length)
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bstyleImportHrefs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 styleImportHrefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('styleImportHrefs'), name + ' 匯入清單要有裸名 styleImportHrefs、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bstyleImportHrefs\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(/^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const rawNames = [...lines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('styleImportHrefs') && maskedNames[rawNames.indexOf('styleImportHrefs')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 styleImportHrefs、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('styleImportHrefs'), name + ' 不得在匯入行之外綁定 styleImportHrefs')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
