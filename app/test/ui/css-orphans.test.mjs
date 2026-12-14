// #1763 C10 孤兒 class 棘輪守門：樣式表（app/ui 底下的 .css）裡定義了、卻沒有任何畫面程式（.mjs／.js／.html）用到的 class，只准減少、不准增加。
//  - 現在多出基準裡沒有的孤兒（新增了一個無人用的 class）→ 紅，訊息寫出是哪幾個 class、怎麼處理（刪掉樣式，或真的用上它；不准加進基準）
//  - 基準裡有、現在已不是孤兒（被用了，或樣式已經刪掉）→ 也紅，要把它從基準拿掉，所以基準只會越來越短
//  - 基準檔只准刪不准加：必須是 PR base（或本機 origin/main）上基準檔的子集（手改基準偷加會紅；機制見 helpers/pr-base.mjs，同 hint-classes.test.mjs）
// 掃描器與判定規則（誰算「用到」、動態拼接的前綴怎麼處理、哪裡是過度近似）都寫在 ci/css-orphans.mjs 開頭。
// 基準：test/golden/css-orphans-baseline.json（只放 class 名稱）。在 app 資料夾執行 node ../ci/css-orphans.mjs 看現況；
// 基準裡有已不是孤兒的：node ../ci/css-orphans.mjs --update（只會刪、不會加）。
// 下面「自證」那幾條用假檔案（記憶體裡的字串，或放在系統暫存資料夾的暫存檔），不碰真的樣式表，證明守門真的會紅、不會誤判。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BASELINE, UPDATE_CMD, addedSinceBase, compareOrphans, definedClasses, dropCommentLines, explainAdded, explainGone, findOrphans,
  readBaseline, scanOrphans, shrinkBaseline, usageOf,
} from '../../../ci/css-orphans.mjs'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT = path.join(root, '..', 'ci', 'css-orphans.mjs')
const GOLDEN_GIT = 'app/test/golden/css-orphans-baseline.json'

const scan = scanOrphans()
const baseline = readBaseline()
const orphanNames = [...scan.orphans.keys()]

// ── 真的樣式表與畫面程式 ──
test('#1763 C10 前提：掃得到足夠的樣式表與畫面程式，基準檔的形狀正確（否則守門是空的）', () => {
  assert.ok(scan.cssFiles >= 10, `只掃到 ${scan.cssFiles} 個樣式表`)
  assert.ok(scan.useFiles >= 100, `只掃到 ${scan.useFiles} 個畫面程式檔`)
  assert.ok(scan.defined.size >= 500, `只讀到 ${scan.defined.size} 個 class 定義（解析壞掉會讓守門變空）`)
  assert.ok(scan.prefixes.length >= 10, `只蒐集到 ${scan.prefixes.length} 個動態前綴（蒐集壞掉會多報孤兒）`)
  assert.deepEqual(baseline, [...new Set(baseline)].sort(), '基準要排序、不重複（node ../ci/css-orphans.mjs --update 產生）')
  for (const n of baseline) assert.match(n, /^[A-Za-z_][\w-]*$/, `基準裡只放 class 名稱：${n}`)
})

test('#1763 C10 棘輪（不准增加）：沒有新的孤兒 class；新增了無人用的 class 要刪掉那條樣式', () => {
  const { added } = compareOrphans(baseline, orphanNames)
  assert.deepEqual(added, [], explainAdded(added, scan.orphans))
})

test('#1763 C10 棘輪（只准減少）：基準裡的 class 都還是孤兒；已不是孤兒的要從基準拿掉', () => {
  const { gone } = compareOrphans(baseline, orphanNames)
  assert.deepEqual(gone, [], explainGone(gone))
})

test('#1763 C10 基準檔只准刪不准加：必須是 PR base（或本機 origin/main）上基準檔的子集（該處還沒有基準檔時略過）', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  // 只有「那個提交裡真的沒有這個檔」才是第一次加入；檔案存在卻讀不出來或解析失敗，一律紅
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const base = JSON.parse(showAt(root, ref, GOLDEN_GIT)).classes
  assert.deepEqual(addedSinceBase(base, baseline), [], '基準檔只准減少：這些名字是這張 PR 加進基準的。新的孤兒請刪掉那條樣式，不要放進基準')
})

// ── 自證：假檔案 ──
const css = { 'ui/themes/a.css': '.used{color:red} .dead{color:blue}' }
const uses = { 'ui/lib/a.mjs': "el.className = 'used'" }
const orphansOf = (c, u) => [...findOrphans(c, u).orphans.keys()]

test('#1763 C10 自證①：新增一個無人用的 class → 紅，訊息寫出 class 名稱、定義在哪、怎麼處理', () => {
  const now = findOrphans(css, uses)
  assert.deepEqual([...now.orphans.keys()], ['dead'])
  // 基準裡沒有 dead：守門會紅
  const bad = compareOrphans([], [...now.orphans.keys()])
  assert.deepEqual(bad.added, ['dead'])
  const msg = explainAdded(bad.added, now.orphans)
  assert.match(msg, /\.dead（定義在 ui\/themes\/a\.css）/, '要寫出是哪個 class、定義在哪個樣式表')
  assert.match(msg, /把那條樣式刪掉/)
  assert.match(msg, /不要把它加進 test\/golden\/css-orphans-baseline\.json/)
  // 基準有 dead：綠（既有的孤兒允許存在，只是不准再多）
  assert.deepEqual(compareOrphans(['dead'], ['dead']), { added: [], gone: [] })
  // 再新增一個沒人用的 class：只有新的那個紅
  const more = findOrphans({ ...css, 'ui/themes/b.css': '.brand-new-orphan{margin:0}' }, uses)
  assert.deepEqual(compareOrphans(['dead'], [...more.orphans.keys()]), { added: ['brand-new-orphan'], gone: [] })
})

test('#1763 C10 自證②：用到的 class 不會被誤判成孤兒（各種寫法）；token 要整個相等', () => {
  const sheet = { 'ui/x.css': ['.a1{} .a2{} .a3{} .a4{} .a5{} .a6{} .a7{} .a8{} .a9{} .a10{} .a11{}', '.m-btn{} .m-btn-big{} .never{}'].join('\n') }
  const use = {
    'ui/p.html': '<p class="a1 other">x</p><i :class="{ a2: ok, \'a3\': no }" :class2="x"></i><b :class="ok ? \'a4\' : \'\'"></b>',
    'ui/l.mjs': [
      "el.classList.add('a5')",
      "document.querySelector('.a6 > span')",
      'const t = `<li class="a7 x">${n}</li>`',
      "h('p', { class: ['a8', ok && 'a9'] })",
      "el.setAttribute('class', 'a10')",
      'const s = "a11"',
    ].join('\n'),
    'ui/b.js': "x.className = 'm-btn-big'",   // 只用 m-btn-big：m-btn 不能因此算用到
  }
  assert.deepEqual(orphansOf(sheet, use), ['m-btn', 'never'])
  assert.deepEqual(orphansOf(sheet, { ...use, 'ui/c.mjs': "box.className = 'm-btn'" }), ['never'], '真的用了 m-btn 就不是孤兒')
})

test('#1763 C10 自證②：動態拼接的前綴（過度近似）——凡以前綴開頭的 class 都算用到，沒有前綴的照樣是孤兒', () => {
  const sheet = { 'ui/x.css': '.tone-busy{} .panel-a{} .st-ok{} .usage-ic-claude{} .k-wait{} .unrelated-c{} .tone{}' }
  const use = {
    'ui/a.mjs': "const c = 'tone-' + kind\nconst d = `panel-${k}`",
    'ui/b.html': '<i class="st-{{ s }}"></i><svg :class="\'usage-ic-\' + name"></svg>',   // 後面是跳脫的引號 \'，真實出處：usage-bar.mjs
    'ui/c.mjs': "const n = 'a b k-'",
  }
  const u = usageOf(use['ui/a.mjs'] + '\n' + use['ui/b.html'] + '\n' + use['ui/c.mjs'], '.mjs')
  assert.deepEqual([...u.prefixes].sort(), ['k-', 'panel-', 'st-', 'tone-', 'usage-ic-'])
  const r = findOrphans(sheet, use)
  assert.deepEqual([...r.orphans.keys()], ['tone', 'unrelated-c'], 'tone（沒有 -）不是前綴開頭的，要照一般規則判；unrelated-c 沒有前綴也沒被用')
  assert.equal(r.savedByPrefix, 5, '五個 class 是靠前綴才算用到（過度近似，報告裡要看得到）')
})

test('#1763 C10 自證③：基準過期 → 紅——基準裡的 class 已被用到、或樣式已刪掉，要從基準拿掉', () => {
  const stale = ['dead', 'was-used', 'style-deleted']
  const now = findOrphans({ 'ui/a.css': '.dead{} .was-used{}' }, { 'ui/a.mjs': "x.classList.add('was-used')" })
  const { added, gone } = compareOrphans(stale, [...now.orphans.keys()])
  assert.deepEqual(added, [])
  assert.deepEqual(gone, ['style-deleted', 'was-used'], '被用到的、樣式已刪的，各自都要抓到')
  const msg = explainGone(gone)
  assert.match(msg, /從 test\/golden\/css-orphans-baseline\.json 拿掉/)
  assert.ok(msg.includes(UPDATE_CMD) && msg.includes('.was-used') && msg.includes('.style-deleted'))
  // 拿掉之後就綠
  assert.deepEqual(compareOrphans(['dead'], [...now.orphans.keys()]), { added: [], gone: [] })
})

test('#1763 C10 自證：--update 的算法只會刪、不會加；手改基準偷加會被「子集比對」抓到', () => {
  assert.deepEqual(shrinkBaseline(['a', 'b', 'c'], ['b', 'c', 'brand-new']), ['b', 'c'], '已不是孤兒的 a 被拿掉，新孤兒 brand-new 不會被放進去')
  assert.deepEqual(shrinkBaseline(['a'], []), [])
  assert.deepEqual(addedSinceBase(['a', 'b'], ['a', 'b']), [])
  assert.deepEqual(addedSinceBase(['a', 'b'], ['b']), [], '變少沒事')
  assert.deepEqual(addedSinceBase(['a', 'b'], ['a', 'b', 'sneaky']), ['sneaky'], '偷加的名字要被抓到')
})

// ── 選擇器解析 ──
test('#1763 C10 解析：註解、@keyframes 名稱、屬性值、數字小數點、url()、字串都不算 class；逗號、巢狀、@media 裡的都要抓到', () => {
  const cls = text => [...definedClasses(text)].sort()
  assert.deepEqual(cls('/* .in-comment{} */ .real{}'), ['real'])
  assert.deepEqual(cls('@keyframes spin{from{opacity:.5}50.5%{opacity:0.5}to{opacity:1}} .after{}'), ['after'], 'keyframes 內容整段略過')
  assert.deepEqual(cls('.a{animation:spin .5s ease;transition:opacity 0.5s,transform .25s;width:calc(100% - .5rem)}'), ['a'], '宣告值裡的 .5s、0.5s 不是 class')
  assert.deepEqual(cls('.bg{background:url(data:image/png;base64,AA.BB{x}) no-repeat} .bg2{background:url("a/b.c.png")}'), ['bg', 'bg2'], 'url() 內容不算')
  assert.deepEqual(cls('.x[data-k=".fake"]{} a[href$=".pdf"]{} .y{content:".str{a}"}'), ['x', 'y'], '屬性值與字串裡的 .xxx 不算')
  assert.deepEqual(cls('.a, .b>.c ,\n.d:hover::after{} .e.f{}'), ['a', 'b', 'c', 'd', 'e', 'f'], '逗號、組合子、串接')
  assert.deepEqual(cls('@media (min-width:600px){.in-media{} @media (hover:hover){.deep:hover{}}} @container (width>400px){.in-ctr{}}'), ['deep', 'in-ctr', 'in-media'], '@media／@container 裡的規則')
  assert.deepEqual(cls('.p{color:red; .nested{color:blue} &.amp{x:y}}'), ['amp', 'nested', 'p'], 'CSS 巢狀')
  assert.deepEqual(cls('.a:not(.b){} .c:is(.d,.e){}'), ['a', 'c', 'd', 'e'], ':not() 裡的 class 是否定、不是替它定樣式，不算；:is() 裡的算')
  assert.deepEqual(cls('@font-face{font-family:x;src:url(a.woff2)} @import url(x.css); .ok{}'), ['ok'])
  assert.deepEqual(cls('.sm\\:flex{} .ok{}'), ['ok', 'sm:flex'], '跳脫字元')
  assert.deepEqual(cls('.a{}'.repeat(3) + ' .broken{'), ['a', 'broken'], '檔案壞在一半時不丟例外，讀得到的照讀')
})

// ── 註解與前綴蒐集 ──
test('#1763 C10 註解：整行註解裡的名字不算用到；行尾註解與字串裡長得像註解的算（過度近似，只會少報）', () => {
  const sheet = { 'ui/x.css': '.line-c{} .block-c{} .html-c{} .tail-c{} .after-glob{}' }
  const mjs = [
    '// 這行說到 line-c 但只是註解',
    '/* block-c 在整行區塊註解裡',
    '   還在註解 */',
    "const ok = 1 // tail-c 在行尾註解：很難和程式分開，算用到",
    "const g = 'ui/**/*.css'",
    "el.className = 'after-glob'",
  ].join('\n')
  assert.deepEqual(orphansOf(sheet, { 'ui/a.mjs': mjs, 'ui/a.html': '<!-- html-c 在 html 註解 --><p></p>' }), ['block-c', 'html-c', 'line-c'], "'ui/**/*.css' 這種字串不會吃掉後面的行（after-glob 要算用到）")
  assert.equal(dropCommentLines('a\n  // x\nb', '.mjs'), 'a\nb')
  assert.equal(dropCommentLines('a /* x */ b', '.mjs'), 'a /* x */ b', '不在行首的區塊註解不動')
  assert.equal(dropCommentLines('/* x */ keep', '.mjs'), ' keep', '行首區塊註解後面還有程式就留著')
})

// ── 已知限制（ci/css-orphans.mjs 開頭第 7 點）：把「現在的行為」鎖住。這兩支哪天變紅，代表有人修了限制，到時把期望改成修好後的樣子並更新開頭那段說明 ──
test('#1763 C10 已知限制(a)：多行模板字串裡「行首 /* 但沒收尾」會被當成區塊註解，吞掉同一個檔案後面的程式——只會多報孤兒（紅燈），影響範圍只有那一個檔案', () => {
  const swallowing = ['const t = `', '/* 這行在模板字串裡，沒有收尾', "el.className = 'swallowed-c'", '`'].join('\n')
  assert.equal(usageOf(swallowing, '.mjs').tokens.has('swallowed-c'), false, '現況：被吞掉的那一行不算用到（限制本身；修好時這裡改成 true）')
  // 方向是多報、不是少報；別的檔案不受影響；同一行就收尾的 /* … */ 不是這個問題
  const sheet = { 'ui/x.css': '.swallowed-c{} .other-file-c{} .closed-c{}' }
  const use = {
    'ui/a.mjs': swallowing,
    'ui/b.mjs': "el.className = 'other-file-c'",
    'ui/c.mjs': ['/* 同一行收尾 */', "el.className = 'closed-c'"].join('\n'),
  }
  assert.deepEqual(orphansOf(sheet, use), ['swallowed-c'], '只有被吞掉那個檔案裡用到的 class 被多報；別的檔案、行內收尾的區塊註解都正常')
  // 後面有 */ 的話，吃到那裡為止（不是一路吃到檔尾）
  const closedLater = ['/* 沒收尾的第一行', "el.className = 'swallowed-c'", '*/ 後面的程式', "el.className = 'after-c'"].join('\n')
  assert.deepEqual([...usageOf(closedLater, '.mjs').tokens].filter(t => /-c$/.test(t)).sort(), ['after-c'], '吃到下一個 */ 為止，後面的行照常算')
})

test('#1763 C10 已知限制(b)：樣式表裡帶跳脫字元的 class（.sm\\:flex）還原成含冒號的名字，用到的 token 不含冒號，永遠被當成孤兒——現況；目前 app/ui 沒有這種 class', () => {
  const sheet = { 'ui/x.css': '.sm\\:flex{} .ok-c{}' }
  const use = { 'ui/a.mjs': "el.className = 'sm:flex ok-c'" }
  assert.deepEqual([...definedClasses(sheet['ui/x.css'])].sort(), ['ok-c', 'sm:flex'], '定義端會還原成含冒號的名字')
  assert.equal(usageOf(use['ui/a.mjs'], '.mjs').tokens.has('sm:flex'), false, '用到端的 token 不含冒號（限制本身；修好時這裡改成 true）')
  assert.deepEqual(orphansOf(sheet, use), ['sm:flex'], '現況：實際有在用也被多報成孤兒（ok-c 正常）')
  // 這種名字進不了基準（基準檔只收字母數字 _ -），所以真的出現時守門會紅，不會被默默放行
  assert.ok(![...baseline].some(n => n.includes(':')), '目前基準裡沒有含冒號的名字')
  assert.ok(![...scan.defined.keys()].some(n => n.includes(':')), '目前 app/ui 的樣式表沒有含冒號的 class')
})

test('#1763 C10 第三方函式庫自己加的 class（xterm.js）：不算孤兒', () => {
  assert.deepEqual(orphansOf({ 'ui/x.css': '.term .xterm-viewport{} .xterm{} .xtermish{}' }, { 'ui/a.mjs': 'x' }), ['term', 'xtermish'])
})

// ── 讀檔（暫存資料夾裡的假檔案）──
test('#1763 C10 自證：從資料夾讀檔——巢狀資料夾、副檔名過濾、vendor／node_modules 略過；假檔案放在暫存資料夾，不碰真的樣式表', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-css-orphans-'))
  const put = (rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
  try {
    put('themes/t.css', '.used-by-html{} .used-by-js{} .used-by-mjs{} .only-in-vendor{} .only-in-json{} .only-in-css{} .dead{}')
    put('parts/p.css', '.only-in-css{}')                                // 別的樣式表提到不算用到
    put('pages/a.html', '<p class="used-by-html">')
    put('pages/sub/b.js', "x.classList.add('used-by-js')")
    put('lib/deep/er/c.mjs', "x.className = 'used-by-mjs'")
    put('vendor/lib.js', "'only-in-vendor'")                           // vendor 略過
    put('node_modules/m/i.mjs', "'only-in-vendor'")
    put('data/d.json', '{"only-in-json":1}')                           // 不是畫面程式的副檔名
    const r = scanOrphans(dir)
    assert.deepEqual([...r.orphans.keys()], ['dead', 'only-in-css', 'only-in-json', 'only-in-vendor'])
    assert.deepEqual(r.orphans.get('only-in-css'), ['parts/p.css', 'themes/t.css'], '同一個 class 定義在兩個樣式表：兩個都列')
    assert.equal(r.cssFiles, 2)
    assert.equal(r.useFiles, 3)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('#1763 C10 腳本單獨執行：印出孤兒清單與統計，數字跟 import 進來掃的一致', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, new RegExp(`孤兒 class 共 ${orphanNames.length} 個（定義共 ${scan.defined.size} 個`))
  for (const n of orphanNames) assert.ok(r.stdout.includes(`.${n}`), `清單裡要有 .${n}`)
})

test('#1763 C10 基準檔檔案本身：放在 test/golden/、鍵是 note 與 classes', () => {
  assert.ok(fs.existsSync(BASELINE), '基準檔不見了')
  const j = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  assert.deepEqual(Object.keys(j), ['note', 'classes'])
  assert.ok(path.relative(root, BASELINE).split(path.sep).join('/') === 'test/golden/css-orphans-baseline.json')
})
