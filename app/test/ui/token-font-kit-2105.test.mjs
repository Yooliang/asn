import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

const SCANNER_IMPORT = "import { FS_ROOT_TOKENS, FS_TOKENS, fsDefinitions, scanFont } from '../helpers/token-font-scan-2105.mjs'"
const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"
const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"
const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"
const EXACT_IMPORTS = [SCANNER_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT]
const BANNED_NAMES = ['FS_TOKENS', 'FS_ROOT_TOKENS', 'scanFont', 'fsDefinitions', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'activeStylesheet', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'boundNames', 'lexJs', 'scan', 'declsOf', 'fontDecls', 'maskCommentsAndStrings', 'customProps', 'hardcodedPx', 'pxByProp', 'varSpans', 'plainPx', 'propertyInitialValues', 'cssTrim', 'MOBILE_FS', 'EXACT', 'FS_NAME', 'TOKEN_NAME', 'FS_VAR']
const importViolations = source => {
  const { masked, tokens } = lexJs(source)
  const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/)
  const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
  const exactLines = new Set()
  maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) })
  const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
  const bound = boundNames(tokens.filter(token => !exactLines.has(token.line)))
  for (const name of BANNED_NAMES) if (bound.has(name)) violations.push('local redefinition: ' + name)
  return violations
}
const maskCssText = css => css.replace(/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|url\([^)]*\)/gi, m => ' '.repeat(m.length))
const topRuleBodies = (css, selector) => {
  const masked = maskCssText(css).replace(/^\uFEFF/, ' ')
  const bodies = []
  let depth = 0, start = 0, open = -1
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i]
    if (ch === '{') { if (depth === 0) open = i; depth++ }
    else if (ch === '}') {
      depth--
      if (depth === 0 && open >= 0) { if (masked.slice(start, open).trim() === selector) bodies.push(masked.slice(open + 1, i)); start = i + 1; open = -1 }
      else if (depth < 0) { depth = 0; start = i + 1 }
    } else if (ch === ';' && depth === 0) start = i + 1
  }
  return bodies
}
const ownDeclText = body => {
  let out = '', depth = 0
  for (const ch of body) {
    if ('{(['.includes(ch)) depth++
    else if ('})]'.includes(ch)) depth = Math.max(0, depth - 1)
    else if (depth === 0) out += ch
  }
  return out
}
const kitBlockHas = (css, selector, tokens) => {
  const decls = Object.entries(tokens).map(([name, value]) => `${name}:${value}`).join('; ')
  return topRuleBodies(css, selector).some(body => new RegExp('(?:^|[;\\s])' + decls + '(?=$|[;\\s])').test(ownDeclText(body)))
}
test('#2105 token 前提：kit.css 的字級變數恰定義兩組（:root 與 .m-body）、值與畫面規範第五節一致，全樹其他 CSS 不重定義（含無 initial-value 的 @property 註冊）', () => {
  const kit = read('ui/themes/base/kit.css')
  const defs = fsDefinitions(kit)
  for (const tokenName of Object.keys(FS_TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [FS_ROOT_TOKENS[tokenName], FS_TOKENS[tokenName]], `${tokenName} 應在 kit.css 恰定義兩次（:root ${FS_ROOT_TOKENS[tokenName]}、.m-body ${FS_TOKENS[tokenName]}）`)
  }
  const declText = tokens => Object.entries(tokens).map(([tokenName, tokenValue]) => `${tokenName}:${tokenValue}`).join('; ')
  assert.equal(kitBlockHas(kit, ':root', FS_ROOT_TOKENS), true, ':root 那組字級變數要真的寫在頂層 :root 區塊裡，選擇器對調、註釋／字串偽造、@media 包裹都不算')
  assert.equal(kitBlockHas(kit, '.m-body', FS_TOKENS), true, '.m-body 那組字級變數要真的寫在頂層 .m-body 區塊裡，選擇器對調、註釋／字串偽造、@media 包裹都不算')
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true })
    .map(f => String(f).split(path.sep).join('/'))
    .filter(f => f.endsWith('.css') && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) {
    assert.deepEqual(fsDefinitions(read(`ui/${f}`)), [], `ui/${f} 不應重定義 --fs-1～--fs-4`)
  }
  assert.deepEqual(fsDefinitions(':root{--fs-3:9px;--fs-3:10px}').map(d => d.value), ['9px', '10px'])
  assert.deepEqual(fsDefinitions('/* --fs-3:9px */ .a{font-size:var(--fs-3)}'), [])
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--fs-3', value: '9px' }])
  assert.deepEqual(fsDefinitions('/* @property --fs-3{initial-value:9px} */ .a{font-size:var(--fs-3)}'), [])
  assert.deepEqual(fsDefinitions('.a{content:";--fs-3:9px"}'), [])
  assert.deepEqual(fsDefinitions(':root{--fs\\-3:9px}'), [{ token: '--fs-3', value: '9px' }])
  assert.deepEqual(fsDefinitions('@property --fs\\-3{initial\\-value:9px}'), [{ token: '--fs-3', value: '9px' }])
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '無 initial-value 的 @property 註冊會掏空字級 token，算重定義')
  assert.deepEqual(fsDefinitions('@property --fs\\-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '跳脫寫法的無 initial-value @property 註冊也算重定義')
  assert.deepEqual(fsDefinitions('@propert\\79 --fs-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '@property 本身跳脫寫法的無 initial-value 註冊也算重定義')
  assert.deepEqual(fsDefinitions('@PROPERTY --fs-3{syntax:"*";inherits:false}'), [{ token: '--fs-3', value: '' }], '大寫 @PROPERTY 無 initial-value 註冊也算重定義')
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"*";inherits:false;/* initial-value:9px */}'), [{ token: '--fs-3', value: '' }], 'initial-value 只寫在註釋裡不算有給')
  assert.deepEqual(fsDefinitions('@property --fs-3{syntax:"initial-value:9px";inherits:false}'), [{ token: '--fs-3', value: '' }], 'initial-value 只寫在字串裡不算有給')
  assert.deepEqual(fsDefinitions('@property --fs-3é{syntax:"*";inherits:false}'), [], '非 ASCII 後綴是不同名字，不誤殺')
  assert.deepEqual(fsDefinitions('@property --fs-33{syntax:"*";inherits:false}'), [], '--fs-33 是不同名字，不誤殺')
  assert.deepEqual(fsDefinitions('/* @property --fs-3{syntax:"*";inherits:false} */ .a{font-size:var(--fs-3)}'), [])
  assert.deepEqual(fsDefinitions('.a{content:"@property --fs-3{syntax:*}"}'), [])
  const rootDecls = declText(FS_ROOT_TOKENS), bodyDecls = declText(FS_TOKENS)
  assert.equal(kitBlockHas(`:root{${rootDecls}}`, ':root', FS_ROOT_TOKENS), true, '頂層 :root 真區塊要通過')
  assert.equal(kitBlockHas(`.m-body{${bodyDecls}}`, '.m-body', FS_TOKENS), true, '頂層 .m-body 真區塊要通過')
  for (const fake of [`/* :root{${rootDecls}} */ .foo{${rootDecls}}`, `.a{content:":root{${rootDecls}}"} .foo{${rootDecls}}`, `@media (max-width:1px){:root{${rootDecls}}}`, `@supports (width:1px){:root{${rootDecls}}}`, `:root{.x{${rootDecls}}}`, `:root{--x:(${rootDecls})}`, ':root{---fs-1:11px; --fs-2:12px; --fs-3:14px; --fs-4:16px}', `:root{${bodyDecls}}`, `.foo{${rootDecls}}`]) {
    assert.equal(kitBlockHas(fake, ':root', FS_ROOT_TOKENS), false, ':root 偽造不算真區塊：' + fake.slice(0, 32))
  }
  for (const fake of [`/* .m-body{${bodyDecls}} */ .bar{${bodyDecls}}`, `.a{content:".m-body{${bodyDecls}}"} .bar{${bodyDecls}}`, `@media (max-width:1px){.m-body{${bodyDecls}}}`, `.m-body{${rootDecls}}`]) {
    assert.equal(kitBlockHas(fake, '.m-body', FS_TOKENS), false, '.m-body 偽造不算真區塊：' + fake.slice(0, 32))
  }
})

test('#2105 kit 字級／間距：宣告恰 48 條（font 16、間距 32），字級 token 用處恰 11、間距 token 用處恰 24，寫死 px 恰為實測五處（字級 --why-fs 間接 12px 一處、間距四處），新增或換值要在同一張 PR 更新守門', () => {
  const css = read('ui/themes/base/kit.css')
  const found = scanFont(css)
  assert.equal(found.decls.length, 48, `kit.css 字級／間距宣告應恰為實測 48 條，掃到 ${found.decls.length} 條，新增宣告（scroll 間距、非 px 單位都算）要在同一張 PR 更新這支守門`)
  assert.equal(found.font.length, 16, `kit.css font-size／font 宣告應恰為實測 16 條，掃到 ${found.font.length} 條`)
  assert.equal(found.spacing.length, 32, `kit.css 間距宣告應恰為實測 32 條，掃到 ${found.spacing.length} 條`)
  assert.equal(found.tokenUses, 11, `kit.css 字級 token 用處應恰為實測 11 處，掃到 ${found.tokenUses} 處，遷移或新增要在同一張 PR 更新這支守門`)
  assert.equal(found.spacing.reduce((n, d) => n + (d.value.match(/var\(--sp-[1-5]\)/g) ?? []).length, 0), 24, 'kit.css 間距 token 用處應恰為實測 24 處，換成 rem／% 等尺度外單位或新增要在同一張 PR 更新這支守門')
  assert.deepEqual(found.px, [{ prop: 'font-size', value: 'var(--why-fs)', px: '12px', via: '--why-fs' }], 'kit.css 字級寫死 px 應恰為 --why-fs 間接的 12px 一處（asn-why 固定 12px，見 docs/唯一出口.md），其他寫死要改 var(--fs-1)～var(--fs-4)')
  assert.deepEqual(found.exact, found.px, 'kit.css 等於字級 token 值的寫死 px 應恰為 --why-fs 那一處')
  assert.deepEqual(found.spacingPx, [
    { prop: 'padding', value: '0 var(--btn-px)', px: '14px', via: '--btn-px' },
    { prop: 'margin-top', value: 'var(--why-gap)', px: '2px', via: '--why-gap' },
    { prop: 'margin-left', value: '-5px', px: '5px' },
    { prop: 'margin-left', value: '-1px', px: '1px' },
  ], 'kit.css 間距寫死 px 應恰為實測四處（--btn-px 手機 14px、--why-gap 2px、提示箭頭與分段鈕邊框的 -5px／-1px），其他寫死要改 var(--sp-1)～var(--sp-5)')
  assert.deepEqual(found.font.filter(d => !/^(?:inherit|var\(--(?:fs-[1-4]|why-fs)\))$/.test(d.value)), [], 'kit.css 字級宣告形狀只准 var(--fs-1)～var(--fs-4)／var(--why-fs) 或 inherit，calc 放大與 rem／%／pt 等尺度外單位都算寫死（格式恰釘：大小寫、空白、備援寫法改了也要更新守門）')
  const spacingValueOk = d => d.value.split(/\s+/).every(part => /^(?:0|var\(--(?:sp-[1-5]|btn-px|why-gap)\)|-5px|-1px)$/.test(part))
  assert.deepEqual(found.spacing.filter(d => !spacingValueOk(d)), [], 'kit.css 間距宣告形狀只准 0／var(--sp-1)～var(--sp-5)／var(--btn-px)／var(--why-gap)／-5px／-1px 的組合（格式恰釘），calc 放大、rem／em 與假 var 都算尺度外')
  for (const bad of ['3rem', '2em', 'calc(var(--sp-2)*3)', 'xvar(--sp-2)', 'var(--evil)', 'var(--sp-2,8px)', '8px']) {
    assert.equal(spacingValueOk({ value: bad }), false, bad + ' 不在間距尺度內')
  }
  for (const good of ['0', 'var(--sp-2)', '0 var(--sp-3) 0 var(--sp-1)', '-5px']) assert.equal(spacingValueOk({ value: good }), true, good)
})

test('#2105 字級掃描規則：大小寫、小數、科學記號與開頭小數正規化，只有真 var(--fs-1)～var(--fs-4)／var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，font 簡寫與間距宣告含 grid-gap／scroll 間距的 px 一併擋，自訂變數間接寫死追定義、假 var 不豁免', () => {
  assert.deepEqual(scanFont('.a{font-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{FONT-SIZE:16PX}').exact.map(d => d.px), ['16PX'])
  assert.deepEqual(scanFont('.a{font-size:16.0px}').exact.map(d => d.px), ['16.0px'])
  assert.deepEqual(scanFont('.a{font-size:16.5px}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:var(--fs-3,16px)}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:VAR( --fs-3 , 16px )}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:var(--x,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:var(--fs-5,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:var(--fs-33,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:calc(16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('/* .a{font-size:16px} */ .b{font-size:var(--fs-3)}').exact, [])
  assert.equal(scanFont('.a{font-size:VAR(--fs-3,16px)}').tokenUses, 1)
  assert.equal(scanFont('.a{font-size:calc(var(--fs-3))}').tokenUses, 1)
  assert.deepEqual(scanFont('.a{font-size:1.6e1px}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scanFont('.a{font-size:16e0px}').exact.map(d => d.px), ['16e0px'])
  assert.deepEqual(scanFont('.a{font-size:.16e2px}').exact.map(d => d.px), ['.16e2px'])
  assert.deepEqual(scanFont('.a{font-size:1.60e+1px}').exact.map(d => d.px), ['1.60e+1px'])
  assert.deepEqual(scanFont('.a{font-size:.5px}').px.map(d => d.px), ['.5px'])
  assert.deepEqual(scanFont('.a{font-size:.5px}').exact, [])
  assert.deepEqual(scanFont('.a{font:16px/1.5 sans-serif}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{FONT:italic bold 1.6e1px/1.5 sans-serif}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scanFont('.a{font:var(--fs-3,16px)/1.5 sans-serif}').px, [])
  assert.deepEqual(scanFont('.a{font-family:sans-serif;font-weight:700}').decls, [])
  assert.deepEqual(
    scanFont('.a{grid-gap:8px;grid-row-gap:4px;grid-column-gap:12px;gap:16px}').decls.map(d => d.prop),
    ['grid-gap', 'grid-row-gap', 'grid-column-gap', 'gap'],
  )
  assert.deepEqual(scanFont('.a{grid-gap:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanFont('.a{margin:8px}').spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(scanFont('.a{margin-top:.5e1px;padding:var(--sp-2,8px)}').spacingPx.map(d => d.px), ['.5e1px'])
  assert.deepEqual(scanFont('.a{margin:0;gap:var(--sp-2)}').spacingPx, [])
  assert.deepEqual(scanFont('.a{scroll-padding-top:16px;scroll-margin:8PX;SCROLL-PADDING:4px}').spacingPx.map(d => d.px), ['16px', '8PX', '4px'])
  assert.deepEqual(scanFont('.a{font-size:1rem}').decls, [{ prop: 'font-size', value: '1rem' }])
  assert.deepEqual(scanFont('.a{font-size:1rem}').px, [])
  assert.deepEqual(scanFont('.a{font-size:120%;font:italic 1em/1.5 sans-serif}').font.map(d => d.prop), ['font-size', 'font'])
  assert.deepEqual(scanFont('.a{font-size:medium}').decls, [{ prop: 'font-size', value: 'medium' }])
  assert.deepEqual(scanFont('.a{margin:1rem;gap:5%;scroll-padding:2em;scroll-margin-top:3vh}').spacing.map(d => d.prop), ['margin', 'gap', 'scroll-padding', 'scroll-margin-top'])
  assert.deepEqual(scanFont('.a{margin:1rem;gap:5%}').spacingPx, [])
  assert.deepEqual(scanFont('.a{--x:1rem;font-size:var(--x)}').decls, [{ prop: 'font-size', value: 'var(--x)' }])
  assert.deepEqual(scanFont('.a{font-size:xvar(--fs-3,1rem)}').decls, [{ prop: 'font-size', value: 'xvar(--fs-3,1rem)' }])
  assert.deepEqual(scanFont('.a{margin-inline:8px;padding-block-start:4px;scroll-padding-inline:2px}').spacingPx.map(d => d.px), ['8px', '4px', '2px'])
  assert.deepEqual(scanFont('.a{--x:16px;font-size:var(--x)}').exact.map(d => [d.px, d.via]), [['16px', '--x']])
  assert.deepEqual(scanFont('.a{--x:var(--y);--y:1.6e1px;font-size:var(--x)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scanFont('.a{--x:6px}.b{--x:16px;font-size:var(--x)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{--x:var(--x);font-size:var(--x,6px)}').exact, [])
  assert.deepEqual(scanFont('.a{--x:var(--fs-3,16px);font-size:var(--x)}').exact, [])
  assert.deepEqual(scanFont('.a{--x:16PX;font-size:calc(VAR( --x ) + 2px)}').exact.map(d => d.px), ['16PX'])
  assert.deepEqual(scanFont('@property --x{syntax:"<length>";inherits:false;initial-value:16px} .a{font-size:var(--x)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('/* @property --x{initial-value:16px} */ .a{font-size:var(--x)}').exact, [])
  assert.deepEqual(scanFont('.a{--pád:16px;font-size:var(--pád)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{margin:var(--pad)} .b{--pad:8px}').spacingPx.map(d => [d.px, d.via]), [['8px', '--pad']])
  assert.deepEqual(scanFont('.a{font-size:xvar(--fs-3,16px);font:italic my-var(--fs-3,16px) sans-serif}').exact.map(d => d.px), ['16px', '16px'])
  assert.deepEqual(scanFont('.a{font-size:.var(--fs-3,16px)}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:évar(--fs-3,16px)}').exact.map(d => d.px), ['16px'])
  assert.equal(scanFont('.a{font-size:xvar(--fs-3)}').tokenUses, 0)
  assert.equal(scanFont('.a{font-size:évar(--fs-3)}').tokenUses, 0)
  assert.deepEqual(scanFont('.a{content:";font-size:16px";font-size:var(--fs-3)}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:"16px"}').px, [])
  assert.equal(scanFont('.a{font-size:"var(--fs-3)"}').tokenUses, 0)
  assert.deepEqual(scanFont('.a{content:"/*";font-size:16px} .b{content:"*/"}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{f\\6f nt-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:v\\61r(--fs-3,16px)}').exact, [])
  assert.equal(scanFont('.a{font-size:v\\61r(--fs-3,16px)}').tokenUses, 1)
  assert.deepEqual(scanFont('.a{font-size:var(--fs\\-3,16px)}').exact, [])
  assert.deepEqual(scanFont('.a{font-size:url(var(--fs-3,16px))}').exact, [])
  assert.equal(scanFont('.a{font-size:url(var(--fs-3))}').tokenUses, 0)
  assert.deepEqual(scanFont('\uFEFF.a{font-size:16px}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('<!--.a{font-size:16px}-->').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{&:hover{font-size:16px}}').exact.map(d => d.px), ['16px'])
  assert.deepEqual(scanFont('.a{font-size:var(--x,var(--fs-3,16px))}').exact, [])
})

test('#2105 載入 kit.css 的頁面清單恰釘，頁面都有以 link href 真載入 kit.css', () => {
  const pagesDir = path.join(root, 'ui/pages')
  const pages = fs.readdirSync(pagesDir, { recursive: true })
    .filter(f => String(f).endsWith('.html'))
    .map(f => String(f).split(path.sep).join('/'))
  const loading = pages.filter(f => sheetLive(`pages/${f}`, read(`ui/pages/${f}`), 'themes/base/kit.css')).sort()
  assert.deepEqual(loading, ['askpass/askpass.html', 'chat/chat.html', 'liff/liff.html', 'list/list.html', 'login/login.html', 'onboard/onboard.html', 'panel/panel.html', 'setup-progress/setup-progress.html', 'toast/toast.html'], '載入 kit.css 的頁面清單變了，新增頁面要確認字級／間距 token 有定義並更新這支守門')
  for (const f of loading) assert.ok(loadsKitCss(read(`ui/pages/${f}`)), `${f} 的 kit.css 連結要同時通過共用 loadsKitCss 判定`)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes/./base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="../../themes//base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/list/list.html', '<base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), true)
  for (const fake of ['<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="print" href="../../themes/base/kit.css">', '<link href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil/themes/base/kit.css">', '<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">', '<link rel="stylesheet" href="../../evil.css" href="../../themes/base/kit.css">']) {
    assert.equal(sheetLive('pages/list/list.html', fake, 'themes/base/kit.css'), false, fake)
  }
})

test('#2105 kit.css 載入判定：註釋裡的假連結、data-href、假檔名與純文字不算載入，真 link 才算', () => {
  assert.equal(loadsKitCss('<!-- themes/base/kit.css -->'), false)
  assert.equal(loadsKitCss('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'), false)
  assert.equal(loadsKitCss('themes/base/kit.css'), false)
  assert.equal(loadsKitCss('<link data-href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css.evil">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css">'), true)
  assert.equal(loadsKitCss("<link rel='stylesheet' href='../../themes/base/kit.css'>"), true)
  assert.equal(loadsKitCss('<LINK REL=stylesheet HREF=../../themes/base/kit.css>'), true)
  assert.equal(loadsKitCss('<link href="../../themes/base/kit.css">'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href=../../themes/base/kit.css/>'), false)
  assert.equal(loadsKitCss('<link rel="stylesheet" href="../../themes/base/kit.css"/>'), true)
  assert.equal(loadsKitCss('<link rel="stylesheet" href=../../themes/base/kit.css />'), true)
})

test('#2105 kit.css 載入判定與字級掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，FS_TOKENS／FS_ROOT_TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-font-kit-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'kit 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(FS_TOKENS), true, 'FS_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.equal(Object.isFrozen(FS_ROOT_TOKENS), true, 'FS_ROOT_TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(FS_TOKENS, { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
  assert.deepEqual(FS_ROOT_TOKENS, { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
  assert.throws(() => { FS_TOKENS['--fs-3'] = '9px' }, TypeError, '改 FS_TOKENS 的值要丟錯')
  assert.equal(FS_TOKENS['--fs-3'], '16px')
  const exactImports = SCANNER_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT
  assert.deepEqual(importViolations(text), [], 'kit 守門要完整匯入共用掃描器、loadsKitCss 與 sheetLive 且不准本地遮蔽')
  assert.deepEqual(importViolations(exactImports), [], '正常完整匯入行要通過')
  for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    for (const fake of ['// ' + exact, '/*\n' + exact + '\n*/', 'const s = `\n' + exact + '\n`', 'const s = "' + exact + '"', exact + ' ', exact + ';', ' ' + exact]) {
      assert.notDeepEqual(importViolations(others + '\n' + fake), [], '假匯入不算完整匯入行：' + fake.slice(0, 24))
    }
  }
  assert.deepEqual(importViolations('#!/usr/bin/env node\n' + exactImports), [], 'hashbang 後的完整匯入行要通過')
  assert.deepEqual(importViolations(exactImports + '\nconst s = "const scan = evil"\n/* const scan = evil */\nconst t = `const scan = evil`\nconst r = /const scan = evil/'), [], '註釋／字串／模板字串／正規式裡的文字不算重定義')
  assert.deepEqual(importViolations(exactImports + '\nconst {scan: renamed} = evil\nconst o = {scan}\nconst x = scan'), [], '改名解構與引用匯入名不算遮蔽')
  assert.notDeepEqual(importViolations(exactImports + '\nconst s = `${(() => { const scan = evil })()}`'), [], '模板字串插值裡的重定義要被抓到')
  assert.notDeepEqual(importViolations("import { FS_TOKENS as _FS_TOKENS, FS_ROOT_TOKENS as _FS_ROOT_TOKENS, fsDefinitions as _fsDefinitions, scanFont as _scanFont } from '../helpers/token-font-scan-2105.mjs'\n" + KIT_IMPORT + '\nconst scanFont = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of bypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  const regexBypasses = [
    n => '{} /"/.test(s); const ' + n + ' = evil', n => 'if (x) /"/.test(s); const ' + n + ' = evil',
    n => 'while (x) /"/.test(s); const ' + n + ' = evil', n => 'for (;;) /"/.test(s); const ' + n + ' = evil',
    n => 'for (const x of y) /"/.test(s); const ' + n + ' = evil', n => 'function f() {} /"/.test(s); const ' + n + ' = evil',
    n => 'class C {} /"/.test(s); const ' + n + ' = evil', n => 'switch (x) {} /"/.test(s); const ' + n + ' = evil',
    n => 'try {} catch (e) {} /"/.test(s); const ' + n + ' = evil', n => 'label: {} /"/.test(s); const ' + n + ' = evil',
    n => 'const q = f() / 2; const ' + n + ' = evil', n => 'const q = {} / 2; const ' + n + ' = evil',
    n => 'const q = (a + b) / c; const ' + n + ' = evil', n => 'let q; q = class {} / 2; const ' + n + ' = evil',
    n => 'let q; q = function () {} / 2; const ' + n + ' = evil',
  ]
  const computedBypasses = [
    n => "const o = {['m'](" + n + ') {} }', n => "class C { ['m'](" + n + ') {} }',
    n => "class C { static ['m'](" + n + ') {} }', n => "const o = { set ['m'](" + n + ') {} }',
    n => "class C { static set ['m'](" + n + ') {} }', n => "const o = { async ['m'](" + n + ') {} }',
    n => "const o = { *['m'](" + n + ') {} }', n => "class C { static async *['m'](" + n + ') {} }',
    n => "const o = { ['m']({" + n + '}) {} }', n => 'const o = { [foo](' + n + ') {} }',
    n => 'const o = { return(' + n + ') {} }', n => 'const o = { function(' + n + ') {} }',
  ]
  const usingBypasses = [
    n => 'using ' + n + ' = evil', n => 'await using ' + n + ' = evil',
    n => 'using other = evil, ' + n + ' = evil2', n => 'for (using ' + n + ' of evil) {}',
    n => '{ using ' + n + ' = evil; }', n => 'async function f() { await using ' + n + ' = evil; }',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of [...regexBypasses, ...computedBypasses, ...usingBypasses]) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  const moreBypasses = [
    n => 'if (x) {} else /"/.test(s); const ' + n + ' = evil', n => 'do /"/.test(s); while (x); const ' + n + ' = evil',
    n => 'label: /"/.test(s); const ' + n + ' = evil', n => 'switch (x) { case 1: /"/.test(s); const ' + n + ' = evil }',
    n => 'switch (x) { default: /"/.test(s); const ' + n + ' = evil }', n => 'export default /"/.test(s); const ' + n + ' = evil',
    n => "import './evil.mjs' /\"/.test(s); const " + n + ' = evil', n => "import {x} from './evil.mjs' /\"/.test(s); const " + n + ' = evil',
    n => 'const other = 1; export {other} /"/.test(s); const ' + n + ' = evil', n => 'let q /"/.test(s); const ' + n + ' = evil',
    n => 'var q /"/.test(s); const ' + n + ' = evil', n => 'let q = 1, r /"/.test(s); const ' + n + ' = evil',
    n => 'outer: for (;;) { break outer /"/.test(s); } const ' + n + ' = evil',
    n => 'outer: for (;;) { continue outer /"/.test(s); } const ' + n + ' = evil',
    n => 'debugger /"/.test(s); const ' + n + ' = evil', n => 'try {} finally {} /"/.test(s); const ' + n + ' = evil',
    n => 'class C { static {} } /"/.test(s); const ' + n + ' = evil', n => 'const f = () => /"/.test(s); const ' + n + ' = evil',
    n => 'const q = a / /"/.test(s); const ' + n + ' = evil', n => 'const q = a ? /"/.test(s) : b; const ' + n + ' = evil',
    n => '/[/"]/.test(s); const ' + n + ' = evil', n => '/a\\/"/.test(s); const ' + n + ' = evil',
    n => '{} /* " */ /"/.test(s); const ' + n + ' = evil', n => 'const/**/' + n + ' = evil',
    n => 'const s = "\\\\"; const ' + n + ' = evil', n => 'const o = { [`m`](' + n + ') {} }',
    n => 'class C { #m(' + n + ') {} }', n => 'class C { static async *#m(' + n + ') {} }',
    n => 'switch (x) { case 1: using ' + n + ' = evil }',
    n => 'async function f() { switch (x) { case 1: await using ' + n + ' = evil } }',
    n => 'export const ' + n + ' = evil', n => 'export default function ' + n + '() {}',
    n => 'export default class ' + n + ' {}', n => '({' + n + '} = evil)',
    n => '[' + n + '] = evil', n => 'for ([' + n + '] of evil) {}',
    n => 'async ' + n + ' => ' + n, n => 'function f(...' + n + ') {}',
    n => 'const C = class ' + n + ' {}', n => 'const f = async function ' + n + '() {}',
    n => "import x from './evil.mjs' with {type: 'json'} /\"/.test(s); const " + n + ' = evil',
    n => 'class C { static { const ' + n + ' = evil } }', n => 'const o = {[(' + n + ') => ' + n + ']: 1}',
    n => 'let q /*c*/ /"/.test(s); const ' + n + ' = evil', n => 'using /*c*/ ' + n + ' = evil',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of moreBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
    for (const kw of ['if', 'while', 'for', 'switch', 'with', 'catch', 'return', 'function', 'class', 'const', 'import', 'using', 'static', 'get', 'set', 'async', 'constructor']) {
      assert.notDeepEqual(importViolations(exactImports + '\nconst o = { ' + kw + '(' + name + ') {} }'), [], kw + ' 方法參數遮蔽要被抓到')
      assert.notDeepEqual(importViolations(exactImports + '\nclass C { ' + kw + '(' + name + ') {} }'), [], kw + ' 類別方法參數遮蔽要被抓到')
    }
  }
  const asiBypasses = [
    n => 'try { class C extends /"/.test(s) {} } catch { const ' + n + ' = evil; const t = "x" }',
    n => 'class C { x = 1\n m(' + n + ') {} }', n => 'class C { x = "s"\n m(' + n + ') {} }',
    n => 'class C { x = [1]\n m(' + n + ') {} }', n => 'class C { x = y\n m(' + n + ') {} }',
    n => 'class C { x = (1)\n m(' + n + ') {} }', n => 'class C { x = `t`\n m(' + n + ') {} }',
    n => 'class C { x = /re/\n m(' + n + ') {} }', n => 'class C { x\n m(' + n + ') {} }',
    n => 'class C { static x = 1\n m(' + n + ') {} }', n => 'class C { #x = 1\n m(' + n + ') {} }',
    n => 'class C { static #x = 1\n m(' + n + ') {} }', n => 'class C { x = f()\n m(' + n + ') {} }',
    n => 'class C { x = 1\n static m(' + n + ') {} }', n => 'class C { x = 1\n set m(' + n + ') {} }',
    n => 'class C { x = 1\n async m(' + n + ') {} }', n => 'class C { x = 1\n async *m(' + n + ') {} }',
    n => 'class C { x = 1\n *m(' + n + ') {} }', n => 'class C { x = 1\n #m(' + n + ') {} }',
    n => "class C { x = 1\n ['m'](" + n + ') {} }', n => "class C { x = 1\n static ['m'](" + n + ') {} }',
    n => 'class C { x = 1\n static #m(' + n + ') {} }', n => 'const o = { [`${"m"}`](' + n + ') {} }',
    n => 'class C { [`m${x}`](' + n + ') {} }', n => 'const o = { [a[`x${y}`]](' + n + ') {} }',
    n => 'export default {' + n + '} = evil', n => 'export default [' + n + '] = evil',
    n => 'const s = `${{' + n + '} = evil}`', n => 'function* g() { yield* {' + n + '} = evil }',
    n => 'let q; q += {' + n + '} = evil', n => 'let q; q ||= [' + n + '] = evil',
    n => 'let q; q &&= {' + n + '} = evil', n => 'let q; q ??= [' + n + '] = evil',
    n => 'let q; q **= {' + n + '} = evil', n => 'let q; q >>>= [' + n + '] = evil',
    n => "class C { a() {} ['m'](" + n + ') {} }', n => 'class C { a() {} *m(' + n + ') {} }',
    n => "class C { static {} ['m'](" + n + ') {} }', n => 'class C { static {} *m(' + n + ') {} }',
    n => 'class C { a() {} [`m${x}`](' + n + ') {} }', n => "class C { a() {} static ['m'](" + n + ') {} }',
  ]
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) {
    for (const make of asiBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 繞法要被抓到：' + make(name))
    }
  }
  for (const lt of ['\r', '\u2028', '\u2029']) {
    const ltBypasses = [
      n => 'class C { x = 1' + lt + ' m(' + n + ') {} }', n => 'class C { x = 1' + lt + ' static m(' + n + ') {} }',
      n => 'class C { x = 1' + lt + ' *m(' + n + ') {} }', n => "class C { x = 1" + lt + " ['m'](" + n + ') {} }',
      n => 'class C { x = 1' + lt + ' [`m${x}`](' + n + ') {} }', n => 'class C { x = 1' + lt + ' async *m(' + n + ') {} }',
      n => 'class C { x = 1 /*c' + lt + 'c*/ m(' + n + ') {} }', n => "class C { x = 1 /*c" + lt + "c*/ ['m'](" + n + ') {} }',
      n => 'class C { x = 1 //c' + lt + ' m(' + n + ') {} }', n => '// const ' + n + ' = evil' + lt + 'const ' + n + ' = evil',
      n => 'const ' + n + lt + '= evil', n => 'class C { x = 1 /*c' + lt + 'c*/ *m(' + n + ') {} }',
    ]
    for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) for (const make of ltBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 換行字元繞法要被抓到：' + JSON.stringify(make(name)))
    }
    assert.deepEqual(importViolations(EXACT_IMPORTS.join(lt) + lt + 'const x = 1'), [], '換行字元分隔的完整匯入行要通過')
  }
  assert.deepEqual(importViolations(EXACT_IMPORTS.join('\r\n') + '\r\nconst x = 1'), [], 'CRLF 分隔的完整匯入行要通過')
  assert.notDeepEqual(importViolations(exactImports + '\nclass C { x = 1\r\n m(scanFont) {} }'), [], 'CRLF 後方法參數遮蔽要被抓到')
  for (const lt of ['\u2028', '\u2029']) for (const quote of ['"', "'"]) for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    const fake = 'const s = ' + quote + lt + exact + lt + quote + '; const scan = evil'
    assert.notDeepEqual(importViolations(others + '\n' + fake), [], '字串內換行字元夾的假匯入不算完整匯入行、同行本地遮蔽要被抓到：' + JSON.stringify(fake))
    if (quote === '"') assert.equal(lexJs(fake).masked.split(/\r\n|[\n\r\u2028\u2029]/)[1].trim(), '', '字串內換行字元夾的匯入行遮罩後要是空白')
    const hidden = 'const s = ' + quote + 'x' + lt + quote + '; const scan = evil; const t = ' + quote + 'y' + lt + quote
    assert.notDeepEqual(importViolations(exactImports + '\n' + hidden), [], '字串內換行字元藏匿的本地遮蔽要被抓到：' + JSON.stringify(hidden))
    assert.deepEqual(importViolations(exactImports + '\nconst s = ' + quote + 'a' + lt + 'const scan = evil' + lt + 'b' + quote), [], '字串內含換行字元的正常寫法不誤殺')
    assert.deepEqual(importViolations(exactImports + '\nconst s = ' + quote + 'a\\' + lt + 'b' + quote + '; const x = scan'), [], '字串內跳脫換行字元的正常寫法不誤殺')
  }
  for (const exact of EXACT_IMPORTS) {
    const others = EXACT_IMPORTS.filter(e => e !== exact).join('\n')
    for (const prefix of ['{} /"/.test(s);', 'if (x) /"/.test(s);', 'while (x) /"/.test(s);', 'try { class C extends /"/.test(s) {} } catch {']) {
      assert.notDeepEqual(importViolations(others + '\n' + prefix + ' const t = "\\\n' + exact + '\n";'), [], '正規式後字串裡的假匯入不算：' + prefix)
    }
  }
  const innocent = [
    'const q1 = a / 2; const {scan: renamed} = evil; const s1 = "const scan = evil"',
    'const q2 = (a + b) / c; const s2 = "const loadsKitCss = evil"',
    'const q3 = f() / 2; const r3 = /const scan = evil/',
    'const q4 = {} / 2; const s4 = "const scan = evil"',
    'const q5 = {a: 1} / 2; const s5 = "const loadsKitCss = evil"',
    'let q6; q6 = class {} / 2; const s6 = "const scan = evil"',
    'let q7; q7 = function () {} / 2; const s7 = "const loadsKitCss = evil"',
    'const q8 = a[0] / 2; const q9 = x++ / 2; const q10 = /re/ / 2',
    "a['m'](scan); const {loadsKitCss: renamed2} = evil",
    "a['m'](scan)\n{}",
    "const o1 = {x: a['m'](scan)}; if (a['m'](loadsKitCss)) {}",
    "const o2 = {['m']: scan}; if (scan) {} while (loadsKitCss) {}",
    'using(scan); using = loadsKitCss; const {scan: renamed3} = evil',
    'const o3 = {using: scan}; o3.using(loadsKitCss)',
    'for (using of scan) {} let using2 = loadsKitCss',
    'const f2 = using => using; f2(scan)',
    'using: for (;;) break using;',
    'const q11 = f() / 2; const s11 = "/"; const t11 = "const scan = evil"',
    'const q12 = {} / 2; const s12 = "/"; const t12 = "const loadsKitCss = evil"',
    'const q13 = a / b / c; const s13 = "const scan = evil"',
    'const q14 = {m() {}} / 2; const s14 = "const scan = evil"',
    'const q15 = a ? {} : {} / 2; const s15 = "const loadsKitCss = evil"',
    'const q16 = {a: {} / 2, b: 1}; const s16 = "const scan = evil"',
    'if (scan) {} else if (loadsKitCss) {} switch (scan) { case loadsKitCss: break }',
    'function f3() { return (scan) } const g3 = typeof (loadsKitCss)',
    'const o4 = {if: scan, while: loadsKitCss, return: 1, function: scan, class: loadsKitCss, const: scan, import: loadsKitCss, using: scan}',
    'class C2 { scan() {} loadsKitCss = evil; #scan; m(o) { return #scan in o } }',
    'const o5 = {scan() {}, loadsKitCss() {}}',
    'scan: for (;;) break scan;',
    'export {scan}',
    "export {x as scan} from './evil.mjs'",
    "a[`m`](scan); class C3 { x = a['m'](loadsKitCss) }",
    'const o6 = {[foo]: scan, [scan]: 1, [loadsKitCss]: 2}',
    'const o7 = {get m() { return scan }, set m(v) {}}',
    'const r4 = /const scan = evil/; const r5 = /[/"]/; const s17 = "const loadsKitCss = evil"',
    'const q17 = /re/g / 2; const s18 = "const scan = evil"',
    'o.return(scan); o.function(loadsKitCss); o.class(scan); o.catch(loadsKitCss); o.import(scan)',
    'const q18 = (class {}) / 2; const q19 = class {} / 2; const s19 = "const scan = evil"',
    'const q20 = a?.b() / 2; const q21 = new Foo() / 2; const s20 = "const loadsKitCss = evil"',
    'const scan\\u200c = evil; const s21 = "const loadsKitCss = evil"',
    'o.scan = evil; globalThis.loadsKitCss = evil',
    'class C4 extends /re/.constructor {}',
    'class C5 { x = 1\n m(o) { return scan } }',
    'const o8 = { [`${"m"}`](o) { return scan } }',
    "class C6 { x = a\n ['m'](scan) }",
    'class C7 { x = 1\n *m(scan) }',
    'class C8 { x = a\n .m(scan) }',
    "class C9 { x = a\r ['m'](scan) }",
    'class C10 { x = 1\u2028 *m(loadsKitCss) }',
    'class C11 { x = a\u2029 `t`(scan) }',
  ]
  for (const code of innocent) {
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '正常寫法不誤殺：' + code)
  }
  for (const name of ['scanFont', 'loadsKitCss', 'sheetLive']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + name + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
