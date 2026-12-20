import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const CSS_REL = '../site_official/public/sub.css'

const unescapeCss = text => text.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|.)/g, (_, esc) => /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc, 16)) : esc)

function radiusRules(css) {
  const bare = maskCommentsAndStrings(css), rules = [], stack = []
  let start = 0
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') { stack.push({ selector: bare.slice(start, i).trim().replace(/[ \t\n\r\f]+/g, ' '), bodyStart: i + 1 }); start = i + 1 }
    else if (bare[i] === '}') {
      const frame = stack.pop()
      if (frame) {
        const decls = scanRadius(bare.slice(frame.bodyStart, i)).radius
        if (decls.length && !frame.selector.startsWith('@')) rules.push([stack.map(f => f.selector).join(' > '), frame.selector, decls.map(d => [d.prop, d.value])])
      }
      start = i + 1
    } else if (bare[i] === ';' && stack.length === 0) start = i + 1
  }
  return rules
}

function measure(css) {
  const found = scanRadius(css), bare = maskCommentsAndStrings(css), plain = unescapeCss(bare)
  return {
    decls: found.radius.map(d => [d.prop, d.value]),
    px: found.px.map(d => [d.prop, d.px]),
    exact: found.exact.length,
    tokenUses: found.tokenUses,
    rules: radiusRules(css),
    imports: [...plain.matchAll(/@import(?![\w-])/gi)].length,
    customPropDefs: [...plain.matchAll(/(?:^|[;{])[ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)[ \t\n\r\f]*:/g)].map(m => m[1]),
    radiusDefs: radiusDefinitions(css),
    registrations: tokenPropertyRegistrations(css),
    radiusVarRefs: found.radius.flatMap(d => [...unescapeCss(d.value).matchAll(/(?<![\w-])var\([ \t\n\r\f]*(--[\w\u0080-\uFFFF-]+)/gi)].map(m => m[1])),
    cornerShapes: [...plain.matchAll(/(?:^|[;{}])[ \t\n\r\f]*((?:-[a-z0-9_-]+-)?corner(?:-[a-z0-9_-]+)*-shape)[ \t\n\r\f]*:([^;}]+)/gi)].map(m => [m[1].toLowerCase(), m[2].trim()]),
    allDecls: [...plain.matchAll(/(?:^|[;{}])[ \t\n\r\f]*all[ \t\n\r\f]*:([^;}]+)/gi)].map(m => m[1].trim()),
  }
}

const EXPECTED = {
  decls: [
    ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'],
    ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '99px'],
    ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '2px'],
    ['border-radius', '50%'], ['border-radius', '99px'],
  ],
  px: [
    ['border-radius', '99px'], ['border-radius', '16px'], ['border-radius', '16px'],
    ['border-radius', '99px'], ['border-radius', '99px'], ['border-radius', '99px'],
    ['border-radius', '16px'], ['border-radius', '16px'], ['border-radius', '2px'],
    ['border-radius', '99px'],
  ],
  exact: 0,
  tokenUses: 0,
  rules: [
    ['', '.tag', [['border-radius', '99px']]],
    ['', '.glass', [['border-radius', '16px']]],
    ['', '.ms li', [['border-radius', '16px']]],
    ['', '.ms em', [['border-radius', '99px']]],
    ['', '.status', [['border-radius', '99px']]],
    ['', '.st', [['border-radius', '99px']]],
    ['', '.table-wrap', [['border-radius', '16px']]],
    ['@media (max-width:760px)', '.matrix tbody tr', [['border-radius', '16px']]],
    ['', '.tl::before', [['border-radius', '2px']]],
    ['', '.tl-dot', [['border-radius', '50%']]],
    ['', '.tl-kind', [['border-radius', '99px']]],
  ],
  imports: 0,
  customPropDefs: [],
  radiusDefs: [],
  registrations: [],
  radiusVarRefs: [],
  cornerShapes: [],
  allDecls: [],
}

test('#2105 官網 sub.css 圓角守門：宣告 11 條、寫死 px 10 處、token 用處 0、恰等於 --radius-1 的 0 處，逐條與所屬選擇器恰釘，新增或改值要在同一張 PR 更新這支守門', () => {
  assert.deepEqual(measure(read(CSS_REL)), EXPECTED)
})

test('#2105 官網 sub.css 載入頁恰釘：log 與 roadmap 的 link 與 script 清單連順序恰釘（home.css 在前、sub.css 在後），無內嵌 style、無 style 屬性、無第二份樣式來源繞過守門', () => {
  const links = [
    '<link rel="stylesheet" href="/home.css">',
    '<link rel="stylesheet" href="/sub.css">',
    '<link rel="icon" href="/img/logo.svg" type="image/svg+xml">',
    '<link rel="icon" href="/img/favicon-32.png" type="image/png" sizes="32x32">',
    '<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">',
  ]
  for (const [page, script] of [['log.html', 'log'], ['roadmap.html', 'roadmap']]) {
    const html = read('../site_official/public/' + page)
    assert.deepEqual([...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]), links, page + ' 的 link 清單與順序恰釘，加第二份樣式表或對調 home/sub 都要更新這支守門')
    assert.deepEqual([...html.matchAll(/<script\b[^>]*>/gi)].map(m => m[0]), [`<script type="module" src="/timeline/${script}.mjs">`], page + ' 的 script 清單恰釘，加腳本改樣式要更新這支守門')
    assert.ok(!/<style[\s>]/i.test(html), page + ' 不准內嵌 style 繞過圓角守門')
    const tags = [...html.matchAll(/<[a-zA-Z][^>]*>/g)].map(m => m[0])
    assert.deepEqual(tags.filter(tag => /[\s/]style\s*=/i.test(tag)), [], page + ' 不准 style 屬性繞過圓角守門')
    assert.deepEqual(tags.filter(tag => /border-radius/i.test(tag)), [], page + ' 的標籤不准直接寫 border-radius 繞過守門')
  }
})

test('#2105 官網 sub.css 圓角掃描規則：加宣告、改值、刪宣告、搬選擇器、廠商前綴、角落長寫、clip-path、corner-shape、all 重置、var 間接、token 用處、@import、@property、定義 --radius-1、跳脫屬性名都抓得到，註釋與字串裡的假宣告不誤殺', () => {
  const css = read(CSS_REL)
  const drift = mutated => assert.notDeepEqual(measure(mutated), EXPECTED)
  drift(css + '\n.evil{border-radius:8px}\n')
  drift(css.replace('border-radius:99px', 'border-radius:98px'))
  drift(css.replace('border-radius:2px;', ''))
  drift(css.replace('.tag{', '.tagx{'))
  drift(css + '\n.evil{-webkit-border-radius:8px}\n')
  drift(css + '\n.evil{border-top-left-radius:8px}\n')
  drift(css + '\n.evil{clip-path:inset(0 round 8px)}\n')
  drift(css + '\n.evil{border-radius:var(--r)}\n')
  drift(css + '\n:root{--r:8px}\n.evil{border-radius:var(--r)}\n')
  drift(css.replace('border-radius:99px', 'border-radius:var(--radius-1)'))
  drift('@import "evil.css";\n' + css)
  drift(css + '\n@property --radius-1{syntax:"<length>";inherits:false;initial-value:8px}\n')
  drift(css + '\n:root{--radius-1:8px}\n')
  drift(css + '\n.evil{border\\-radius:8px}\n')
  drift(css + '\n.evil{BORDER-RADIUS:8px}\n')
  drift(css.replace('border-radius:50%', 'border-radius:49%'))
  drift(css + '\n.tag{corner-shape:squircle}\n')
  drift(css + '\n.tag{corner-top-left-shape:bevel}\n')
  drift(css + '\n.tag{all:unset}\n')
  drift(css + '\n.tag{all:revert}\n')
  assert.deepEqual(measure(css + '\n/* .evil{border-radius:8px} */\n'), EXPECTED, '註釋裡的假宣告不算')
  assert.deepEqual(measure(css + '\n.evil{content:"border-radius:8px"}\n'), EXPECTED, '字串裡的假宣告不算')
})

const EXACT_IMPORTS = [
  "import { radiusDefinitions, scanRadius, tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'",
  "import { maskCommentsAndStrings } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'",
  "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'",
]
const BANNED_NAMES = ['radiusDefinitions', 'scanRadius', 'tokenPropertyRegistrations', 'maskCommentsAndStrings', 'boundNames', 'lexJs', 'measure', 'radiusRules', 'EXPECTED']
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

test('#2105 官網 sub.css 守門掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋也不算', () => {
  const self = read('test/ui/token-radius-site-official-sub-2105.test.mjs')
  const own = importViolations(self).filter(v => !/^local redefinition: (measure|radiusRules|EXPECTED)$/.test(v))
  assert.deepEqual(own, [])
  for (const name of ['scanRadius', 'maskCommentsAndStrings', 'boundNames']) {
    assert.ok(importViolations(self + `\nconst ${name} = evil\n`).length > 0, `本地遮蔽 ${name} 要抓到`)
  }
  const faked = self.replace(EXACT_IMPORTS[0], `/* ${EXACT_IMPORTS[0]} */`)
  assert.ok(importViolations(faked).some(v => v.startsWith('missing exact import')), '註釋裡的假匯入不算')
})
