import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'
import { loadsKitCss } from '../helpers/kit-css-load.mjs'
import { sheetLive } from '../helpers/sheet-live-2105.mjs'
import { TOKENS, customProps, maskCommentsAndStrings, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'); const read = rel => fs.readFileSync(path.join(root, rel), 'utf8'); const decodePct = text => text.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
const evalNum = token => { const expr = token.replace(/[()'\x60_\s]/g, ''); if (!/^[0-9a-fA-FxXbBoO.]+(?:[+\-*\/][0-9a-fA-FxXbBoO.]+)*$/.test(expr)) return NaN; return expr.split(/(?=[+\-])/).reduce((sum, term) => { const sign = term.startsWith('-') ? -1 : 1; const val = term.replace(/^[+-]/, '').split(/(?=[*\/])/).reduce((acc, part) => { const v = Number(part.replace(/^[*\/]/, '')); return part.startsWith('*') ? acc * v : part.startsWith('/') ? acc / v : v }, 1); return sum + sign * val }, 0) }; const decodeCharCodeAliases = text => { let out = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\(\s*\(\s*([0-9]+(?:\.[0-9]+)?)\s*\)\s*,/g, '($1,').replace(/,\s*\(\s*([0-9]+(?:\.[0-9]+)?)\s*\)/g, ',$1'); const dec = nums => nums.split(',').filter(n => n.trim()).map(n => { const v = Number(n.trim().replace(/_/g, '')); return Number.isInteger(v) && v >= 0 && v <= 0x10ffff ? String.fromCodePoint(v) : '' }).join(''); for (const m of [...text.matchAll(/(?:const|let|var|,|;)\s*([A-Za-z_$][\w$]*)\s*=\s*(?:String\s*(?:\.\s*|\[\s*['\x60]))?from(?:CharCode|CodePoint)\b/g), ...text.matchAll(/\{\s*from(?:CharCode|CodePoint)\s*:\s*([A-Za-z_$][\w$]*)\s*\}\s*=\s*String\b/g)]) out = out.replace(new RegExp('\\b' + m[1] + '\\s*\\(\\s*([0-9a-fA-FxXbBoO_,\\s]+)\\)', 'g'), (_, nums) => dec(nums)); for (const m of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\[([0-9a-fA-FxXbBoO_,\s]+)\]/g)) out = out.replace(new RegExp('from(?:CharCode|CodePoint)\\s*\\(\\s*\\.\\.\\.\\s*' + m[1] + '\\b\\s*\\)', 'g'), () => dec(m[2])); return out }
const decodeRefs = text => decodePct(decodePct(decodeCharCodeAliases(text).replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\batob\(\s*['"`]([A-Za-z0-9+/=]+)['"`]\s*\)/g, (_, b64) => { try { return Buffer.from(b64, 'base64').toString('latin1') } catch { return _ } }).replace(/(?:String\s*(?:\.\s*|\[\s*['"`]))?from(?:CharCode|CodePoint)(?:['"`]\s*\])?(?:\s*\/\*[\s\S]*?\*\/)?\s*(?:\)\s*)?(?:\.\s*(?:apply|call)\s*\(\s*[^,()]+,\s*\[?|\?\.\s*\(|\(\s*(?:\/\*[\s\S]*?\*\/\s*)?(?:\.\.\.\s*)?\[?)\s*([0-9a-fA-FxXbBoO_,\s.'"+\-*\/]+?)(?:\])?\s*\)/g, (whole, nums) => nums.split(',').filter(n => n.trim()).map(n => { const v = evalNum(n); return Number.isInteger(v) && v >= 0 && v <= 0x10ffff ? String.fromCodePoint(v) : '' }).join('') || whole).replace(/['"`]([^'"`]+)['"`]\s*\.\s*split\(\s*(['"`])\2\s*\)\s*\.\s*reverse\(\)\s*\.\s*join\(\s*(['"`])\3\s*\)/g, (_, str) => [...str].reverse().join(''))).replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&hyphen;/gi, '-').replace(/&colon;/gi, ':').replace(/&percnt;/gi, '%').replace(/&apos;/gi, String.fromCharCode(39)).replace(/&quot;/gi, String.fromCharCode(34)).replace(/&period;/gi, '.').replace(/&Tab;/g, '\t').replace(/&NewLine;/g, '\n').replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').replace(/[\t\n\r]/g, ' ').replace(/\[([0-9a-fA-FxXbBoO_,\s]+)\]\s*\.\s*map\s*\([^)]*?from(?:CharCode|CodePoint)[^)]*?\)\s*\)?\s*\.\s*join\s*\(\s*(['"`])\2\s*\)/g, (_, nums) => nums.split(',').filter(n => n.trim()).map(n => { const v = Number(n.trim()); return Number.isInteger(v) && v >= 0 && v <= 0x10ffff ? String.fromCodePoint(v) : '' }).join('')).replace(/TextDecoder\s*\([^)]*\)\s*\.\s*decode\s*\(\s*(?:new\s+)?Uint8Array\s*(?:\(\s*\[|\.\s*from\s*\(\s*\[)([0-9,\s]+)\]\s*\)\s*\)/g, (_, nums) => nums.split(',').filter(n => n.trim()).map(n => String.fromCodePoint(Number(n.trim()))).join('')).replace(/(?:String\s*(?:\.\s*|\[\s*['"`]))?from(?:CharCode|CodePoint)(?:['"`]\s*\])?(?:\s*\/\*[\s\S]*?\*\/)?\s*(?:\)\s*)?(?:\.\s*(?:apply|call)\s*\(\s*[^,()]+,\s*\[?|\?\.\s*\(|\(\s*(?:\/\*[\s\S]*?\*\/\s*)?(?:\.\.\.\s*)?\[?)\s*([0-9a-fA-FxXbBoO_,\s.'"+\-*\/]+?)(?:\])?\s*\)/g, (whole, nums) => nums.split(',').filter(n => n.trim()).map(n => { const v = evalNum(n); return Number.isInteger(v) && v >= 0 && v <= 0x10ffff ? String.fromCodePoint(v) : '' }).join('') || whole))
const spJsHit = text => { const bare = decodeRefs(text.replace(/(?<!\\)\\[tnrfv]/g, ' ').replace(/(https?|ftp|file|blob|data):\/\//g, '$1:\u0001\u0001').replace(/(^|[^\/])\/\/[^\n\r\u2028\u2029]*/g, '$1')).replace(/\/\*[\s\S]*?\*\//g, ''); const flat = bare.replace(/\$\{/g, '').replace(/['"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--sp-[1-5](?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--sp-[1-5](?![\w\u0080-\uFFFF-])\s*:|@property(?:\s|\/\*[\s\S]*?\*\/)*--sp-[1-5](?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--sp-[1-5](?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<![\w$\u0080-\uFFFF-])name\s*:\s*['\"`]?--sp-[1-5](?![\w\u0080-\uFFFF-])/.test(bare)) }
const referencesKit = (page, html) => /kit\.css/i.test(decodeRefs(html).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '')) || sheetLive(page, decodePct(html).replace(/\smedia\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/\sdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])/gi, ''), 'themes/base/kit.css')
const maskCssComments = css => { let out = '', i = 0; while (i < css.length) { const ch = css[i]; if (css.startsWith('/*', i)) { const close = css.indexOf('*/', i + 2); const end = close < 0 ? css.length : close + 2; out += ' '.repeat(end - i); i = end } else if (ch === '"' || ch === "'") { let j = i + 1; while (j < css.length && css[j] !== ch) { if (css[j] === '\\') j++; j++ } out += css.slice(i, Math.min(j + 1, css.length)); i = j + 1 } else { out += ch; i++ } } return out }; const ownDeclText = body => { let out = '', depth = 0; for (const ch of body) { if (ch === '{') depth++; else if (ch === '}') depth = Math.max(0, depth - 1); else if (depth === 0) out += ch } return out }; const topRules = css => { const masked = maskCssComments(css).replace(/^\uFEFF/, ' '); const rules = []; let depth = 0, start = 0, open = -1, quote = null; for (let i = 0; i < masked.length; i++) { const ch = masked[i]; if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue } if (ch === '"' || ch === "'") { quote = ch; continue } if (ch === '{') { if (depth === 0) open = i; depth++ } else if (ch === '}') { depth--; if (depth === 0 && open >= 0) { rules.push([masked.slice(start, open).trim().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ','), ownDeclText(masked.slice(open + 1, i))]); start = i + 1; open = -1 } else if (depth < 0) { depth = 0; start = i + 1 } } else if (ch === ';' && depth === 0) start = i + 1 } return rules }
const boundSpacing = css => topRules(css).map(([sel, body]) => [sel, scan('.x{' + body + '}').decls.map(d => d.prop + ':' + d.value)]).filter(([, decls]) => decls.length); const boundCustom = css => topRules(css).map(([sel, body]) => [sel, [...customProps(';' + body).entries()].filter(([propName]) => /^--(?:sp-[1-5]|btn-px|why-gap)$/.test(propName))]).filter(([, decls]) => decls.length); const cspBlocksStyles = html => { const bare = decodeRefs(html.replace(/<!--[\s\S]*?-->/g, '').replace(/%/g, '\u0002')); const noScript = bare.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''); for (const m of noScript.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) { const attrs = {}; for (const a of m[0].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[a[1].toLowerCase()] ??= a[2] ?? a[3] ?? a[4]; if ((attrs['http-equiv'] ?? '').trim().toLowerCase() !== 'content-security-policy') continue; const dirs = {}; for (const part of (attrs.content ?? '').split(';')) { const [dirName, ...vals] = part.trim().split(/\s+/).filter(Boolean); if (dirName) dirs[dirName.toLowerCase()] ??= vals.map(v => v.toLowerCase()) } const eff = dirs['style-src-elem'] ?? dirs['style-src'] ?? dirs['default-src']; if (eff && (eff.length === 0 || (eff.length === 1 && eff[0] === "'none'"))) return true } return (/(?:createElement\s*\(\s*['"`]meta['"`]|httpEquiv|setAttribute\s*\(\s*['"`]http-equiv['"`])/.test(bare) || (/(?:insertAdjacentHTML|document\s*\.\s*write|innerHTML\s*\+=|outerHTML\s*\+=)/.test(bare) && /<meta\b[^>]*content-security-policy/i.test(bare))) && /content-security-policy/i.test(bare) && /(?:style-src(?:-elem)?|default-src)(?:\s+'none'|\s*['"`]\s*(?:;|$))/i.test(bare) }
; const headWipe = text => { const bare = decodeRefs(text); const head = String.raw`(?:document\s*\.\s*head|document\s*\[\s*['\x60\x22]head['\x60\x22]\s*\]|(?<![\w$.])head|\.\.\.\s*head)`; const wipe = String.raw`(?:(?:\?\.)?\s*\.\s*(?:replaceChildren|replaceWith|remove)\s*(?:\?\.)?\s*\(|\?\.\s*(?:replaceChildren|replaceWith|remove)\s*(?:\?\.)?\s*\(|(?:\?\.)?\s*\[\s*['"\x60](?:replaceChildren|replaceWith|remove)['"\x60]\s*\]\s*\(|(?:\?\.)?\s*\.\s*(?:innerHTML|outerHTML|textContent|innerText)\s*=(?!=)|(?:\?\.)?\s*\[\s*['"\x60](?:innerHTML|outerHTML|textContent)['"\x60]\s*\]\s*=(?!=))`; if (new RegExp(head + wipe).test(bare) || new RegExp(String.raw`\bdocumentElement` + wipe).test(bare)) return true; for (const m of bare.matchAll(/(?:const|let|var|,|;)\s*([A-Za-z_$][\w$]*)\s*=\s*document\s*(?:\.\s*head|\[\s*['\x60]head['\x60]\s*\])/g)) if (new RegExp('\\b' + m[1] + wipe).test(bare)) return true; return /(?:querySelector\s*\(\s*['"`]head['"`]\s*\)|getElementsByTagName\s*\(\s*['"`]head['"`]\s*\)\s*(?:\[\s*0\s*\]|\.item\s*\(\s*0\s*\)))\s*(?:\?\.)?\s*\.\s*(?:replaceChildren|replaceWith|remove)\s*(?:\?\.)?\s*\(|(?:querySelector\s*\(\s*['"`]head['"`]\s*\)|getElementsByTagName\s*\(\s*['"`]head['"`]\s*\)\s*(?:\[\s*0\s*\]|\.item\s*\(\s*0\s*\)))\s*(?:\?\.)?\s*\.\s*(?:innerHTML|outerHTML|textContent|innerText)\s*=(?!=)|Element\s*\.\s*prototype\s*\.\s*(?:replaceChildren|replaceWith|remove)\s*\.\s*call\s*\(\s*(?:document\s*\.\s*head|head)\b|(?:document\s*\.\s*head|(?<![\w$.])head|\.\.\.\s*head)\s*\.\s*first(?:Element)?Child\s*(?:\?\.)?\s*\.\s*remove\s*\(|(?:document\s*\.\s*head|(?<![\w$.])head)\s*\.\s*querySelectorAll\s*\(\s*['"`]\*['"`]\s*\)[\s\S]*?\.(?:remove|removeChild)\s*(?:\?\.)?\s*\(|querySelectorAll\s*\(\s*['"`]head\s*(?:>\s*)?\*['"`]\s*\)[\s\S]*?\.(?:remove|removeChild)\s*(?:\?\.)?\s*\(|(?:querySelectorAll\s*\(\s*['"`]\*['"`]\s*\)|getElementsByTagName\s*\(\s*['"`]\*['"`]\s*\)|\bdocument\.all\b)[\s\S]*?(?:(?:tagName|nodeName|localName)(?:\s*\.\s*toLowerCase\s*\(\s*\))?\s*(?:===?|!==?)\s*['"`](?:LINK|link)['"`]|\brel\s*===?\s*['"`]stylesheet['"`]|['"`](?:LINK|link)['"`]\s*===?\s*[\w$.]+\s*\.\s*(?:tagName|nodeName|localName)|\.matches\s*\(\s*['"`]link['"`]\s*\)|instanceof\s+HTMLLinkElement)[\s\S]*?(?:\.(?:remove|removeChild)\s*(?:\?\.)?\s*\(|\.\s*(?:disabled|media|outerHTML)\s*=(?!=))|(?:querySelectorAll\s*\(\s*['"`]link['"`]\s*\)|getElementsByTagName\s*\(\s*['"`]link['"`]\s*\)(?:\s*\[\s*0\s*\])?)[\s\S]*?(?:\.(?:remove|removeChild)\s*(?:\?\.)?\s*\(|\.\s*(?:disabled|media|outerHTML)\s*=(?!=))|\bdocument\.all\s*\.\s*tags\s*\(\s*['"`]link['"`]\s*\)[\s\S]*?\.(?:remove|removeChild)\s*(?:\?\.)?\s*\(|(?:document\s*\.\s*head|(?<![\w$.])head|\.\.\.\s*head)\s*\.\s*(?:childNodes|children)\b[\s\S]*?\.(?:remove|removeChild)\s*(?:\?\.)?\s*\(|(?:document\s*\.\s*head|(?<![\w$.])head)\s*\.\s*removeChild\s*\(|\bdocument\s*\.\s*open\s*\(\s*\)[\s\S]*?\bdocument\s*\.\s*write\s*\(|selectNodeContents\s*\(\s*(?:document\s*\.\s*head|head)\s*\)[\s\S]*?deleteContents\s*\(/i.test(bare) }

const indirectJsHit = text => { const bare = decodeRefs(text.replace(/(?<!\\)\\[tnrfv]/g, ' ').replace(/(https?|ftp|file|blob|data):\/\//g, '$1:\u0001\u0001').replace(/(^|[^\/])\/\/[^\n\r\u2028\u2029]*/g, '$1')).replace(/\/\*[\s\S]*?\*\//g, ''); const flat = bare.replace(/\$\{/g, '').replace(/['"`+\s{}]/g, ''); return /(?:(?<![\w$\u0080-\uFFFF-])setProperty\]?\)*\??\.?\(\(*|(?<![\w$\u0080-\uFFFF-])registerProperty\]?\)*\??\.?\(.{0,500}?(?:(?<![\w$\u0080-\uFFFF-])\[?name\]?:\(*|(?:(?<![\w$\u0080-\uFFFF-])name|(?<![\w$\u0080-\uFFFF-])get(?:name|\[name\]))\(\)return\(*))--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])/.test(flat) || /(?<![\w\u0080-\uFFFF-])--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])\s*:|@property(?:\s|\/\*[\s\S]*?\*\/|\$\{['\"`]?)*--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])/i.test(bare) || (/(?<![\w$\u0080-\uFFFF-])setProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<!var\(\s*)--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])/i.test(bare)) || (/(?<![\w$\u0080-\uFFFF-])registerProperty(?![\w$\u0080-\uFFFF])/.test(bare) && /(?<![\w$\u0080-\uFFFF-])name\s*:\s*['\"`]?--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])/.test(bare)) }
const SCANNER_IMPORT = "import { TOKENS, customProps, maskCommentsAndStrings, scan, spDefinitions, spacingTokenClasses, usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"; const RADIUS_IMPORT = "import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'"; const KIT_IMPORT = "import { loadsKitCss } from '../helpers/kit-css-load.mjs'"; const SHEET_IMPORT = "import { sheetLive } from '../helpers/sheet-live-2105.mjs'"; const GUARD_IMPORT = "import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'"; const EXACT_IMPORTS = [SCANNER_IMPORT, RADIUS_IMPORT, KIT_IMPORT, SHEET_IMPORT, GUARD_IMPORT]
const BANNED_NAMES = ['TOKENS', 'scan', 'spDefinitions', 'spacingTokenClasses', 'usesClass', 'scanRadius', 'radiusDecls', 'RADIUS_TOKENS', 'radiusDefinitions', 'tokenPropertyRegistrations', 'loadsKitCss', 'sheetLive', 'linkTags', 'tagAttrs', 'resolveHref', 'decodeEntities', 'entityChar', 'NAMED_ENTITIES', 'RAW_TEXT', 'BREAKOUT', 'INTEGRATION', 'stripComments', 'maskCommentsAndStrings', 'customProps', 'spacingDecls', 'varSpans', 'hardcodedPx', 'cssTrim', 'boundNames', 'lexJs']
const importViolations = source => {
const { masked, tokens } = lexJs(source); const maskedLines = masked.split(/\r\n|[\n\r\u2028\u2029]/), sourceLines = source.split(/\r\n|[\n\r\u2028\u2029]/); const skeleton = line => line.replace(/'[^']*'/, m => "'" + ' '.repeat(m.length - 2) + "'")
const exactLines = new Set(); maskedLines.forEach((line, idx) => { if (EXACT_IMPORTS.some(exact => skeleton(exact) === line && sourceLines[idx] === exact)) exactLines.add(idx) }); const violations = EXACT_IMPORTS.filter(exact => !maskedLines.some((line, idx) => skeleton(exact) === line && sourceLines[idx] === exact)).map(exact => 'missing exact import: ' + exact)
const bound = boundNames(tokens.filter(token => !exactLines.has(token.line))); for (const name of BANNED_NAMES) if (bound.has(name)) violations.push('local redefinition: ' + name); return violations
}
test('#2105 token 前提：kit.css 的間距變數值與畫面規範第五節一致，ui 全樹 CSS、頁面內嵌 style 與 JS setProperty／registerProperty 都不重定義（含 entity／跳脫／字串拼接繞法）', () => {
  const kit = read('ui/themes/base/kit.css'); const defs = spDefinitions(kit)
  for (const [tokenName, value] of Object.entries(TOKENS)) {
    assert.deepEqual(defs.filter(d => d.token === tokenName).map(d => d.value), [value], `${tokenName} 應在 kit.css 恰定義一次且為 ${value}`)
  }
assert.deepEqual(boundCustom(kit), [[':root', [['--sp-1', ['4px']], ['--sp-2', ['8px']], ['--sp-3', ['12px']], ['--sp-4', ['16px']], ['--sp-5', ['24px']], ['--btn-px', ['var(--sp-3)']], ['--why-gap', ['2px']]]], ['.m-body', [['--btn-px', ['14px']]]]], 'kit.css 間距 token 與間接變數應恰綁在頂層 :root（--sp-1～--sp-5、--btn-px、--why-gap）與 .m-body（手機 --btn-px:14px），搬選擇器、包 @media、對調選擇器都要在同一張 PR 更新這支守門'); assert.deepEqual(boundCustom(':root{--sp-2:8px;--btn-px:var(--sp-3);--why-gap:2px}.m-body{--btn-px:14px}'), [[':root', [['--sp-2', ['8px']], ['--btn-px', ['var(--sp-3)']], ['--why-gap', ['2px']]]], ['.m-body', [['--btn-px', ['14px']]]]], '頂層真區塊的選擇器綁定要通過'); for (const fake of ['.unused{--sp-2:8px}', '@media print{:root{--sp-2:8px}}', '@supports (width:1px){:root{--sp-2:8px}}', ':root{.x{--sp-2:8px}}', '/* :root{--sp-2:8px} */ .unused{--sp-2:8px}', '.a{content:":root{--sp-2:8px}"} .unused{--sp-2:8px}', '.m-body{--sp-2:8px}']) assert.notDeepEqual(boundCustom(fake), [[':root', [['--sp-2', ['8px']]]]], '搬走或包裹的 --sp-2 不算綁在頂層 :root：' + fake.slice(0, 32))
assert.notDeepEqual(boundCustom(':root{--btn-px:var(--sp-3)}.unused{--btn-px:14px}'), [[':root', [['--btn-px', ['var(--sp-3)']]]], ['.m-body', [['--btn-px', ['14px']]]]], '手機 --btn-px:14px 搬離 .m-body 不算綁定'); assert.notDeepEqual(boundCustom('.m-body{--btn-px:var(--sp-3)}:root{--btn-px:14px}'), [[':root', [['--btn-px', ['var(--sp-3)']]]], ['.m-body', [['--btn-px', ['14px']]]]], ':root 與 .m-body 的 --btn-px 對調不算綁定')
  const cssFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.css$/i.test(f) && f !== 'themes/base/kit.css')
  assert.ok(cssFiles.length >= 10, `只掃到 ${cssFiles.length} 支其他 CSS，守門可能是空的`)
  for (const f of cssFiles) { const text = read(`ui/${f}`); assert.deepEqual(spDefinitions(text), [], `ui/${f} 不應重定義 --sp-1～--sp-5`); assert.deepEqual([...customProps(text).entries()].filter(([propName]) => propName === '--btn-px' || propName === '--why-gap'), [], `ui/${f} 不應定義間接間距變數 --btn-px／--why-gap`); assert.doesNotMatch(maskCommentsAndStrings(text), /@property\s+--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])/i, `ui/${f} 不應以 @property 註冊 --btn-px／--why-gap（無 initial-value 會改繼承）`) }
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')); const pageFiles = uiFiles.filter(f => /\.html$/i.test(f))
  assert.ok(pageFiles.length >= 5, `只掃到 ${pageFiles.length} 支頁面，內嵌 style 前提可能是空的`)
  for (const f of pageFiles) { const text = read(`ui/${f}`); assert.deepEqual(spDefinitions(text), [], `ui/${f} 內嵌 style 不應重定義 --sp-1～--sp-5`); assert.deepEqual([...customProps(text).entries()].filter(([propName]) => propName === '--btn-px' || propName === '--why-gap'), [], `ui/${f} 內嵌 style 不應定義間接間距變數 --btn-px／--why-gap`); assert.doesNotMatch(maskCommentsAndStrings(text), /@property\s+--(?:btn-px|why-gap)(?![\w\u0080-\uFFFF-])/i, `ui/${f} 不應以 @property 註冊 --btn-px／--why-gap（無 initial-value 會改繼承）`); for (const m of text.matchAll(/(?<![\w-])style\s*=\s*"([^"]*)"|(?<![\w-])style\s*=\s*'([^']*)'|(?<![\w-])style\s*=\s*([^\s>]+)/gi)) { assert.deepEqual(spDefinitions('.x{' + decodeRefs(m[1] ?? m[2] ?? m[3]) + '}'), [], `ui/${f} style 屬性不應重定義 --sp-1～--sp-5`); assert.deepEqual([...customProps('.x{' + decodeRefs(m[1] ?? m[2] ?? m[3]) + '}').entries()].filter(([propName]) => propName === '--btn-px' || propName === '--why-gap'), [], `ui/${f} style 屬性不應定義間接間距變數 --btn-px／--why-gap`) } }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js|html)$/i.test(f))) { const text = read(`ui/${f}`); assert.equal(spJsHit(text), false, `ui/${f} 不應用 setProperty／registerProperty／cssText 重定義 --sp-1～--sp-5（entity、跳脫、字串拼接都算）`); assert.equal(indirectJsHit(text), false, `ui/${f} 不應用 setProperty／registerProperty／cssText／@property 重定義或註冊間接間距變數 --btn-px／--why-gap（無 initial-value 會改繼承）`) }
for (const hit of ["CSS.registerProperty({name:'--btn-px',syntax:'*',inherits:false})", "CSS.registerProperty({name:'--why-gap',syntax:'*',inherits:false})", "sheet.insertRule('@property --btn-px{syntax:*}',0)", "el.style.setProperty('--btn-px','99px')", "el.style.cssText='--why-gap:9px'", "sheet.insertRule(`@property ${'--btn-px'}{syntax:'*';inherits:false}`,0)"]) assert.equal(indirectJsHit(hit), true, 'JS 重定義／註冊間接間距變數要被抓到：' + hit); for (const miss of ["el.style.setProperty('--brand','var(--btn-px)')", "const x = 'padding:0 var(--btn-px)'", "CSS.registerProperty({name:'--btn-pxx',syntax:'*'})"]) assert.equal(indirectJsHit(miss), false, '不是重定義間接間距變數不誤殺：' + miss)
  for (const hit of ["el.style.setProperty('--sp-2','9px')", "el.style.setProperty('--sp'+'-2','9px')", 'el.style.setProperty(`--sp-${2}`,"9px")', String.raw`el.style.setProperty('\u002d\u002dsp-2','9px')`, String.raw`el.style.setProperty('\x2d\x2dsp\x2d2','9px')`, "el.style.setProperty('&#45;&#45;sp-2','9px')", "el.style.setProperty('&#x2d;&#x2d;sp&#45;2','9px')", "CSS.registerProperty({name:'--sp-2',syntax:'*',inherits:false})", "el.style.cssText='--sp-2:9px'", "sheet.insertRule(':root{--sp-2:9px}',0)", 'sheet.insertRule("@property --sp-2{syntax:*;inherits:false}",0)', "el.style['setProperty']('--sp-2','9px')", "el.style.setProperty/*x*/('--sp-2','9px')", "el.style.cssText='color:red;--sp-2:9px'", "sheet.insertRule('.a{color:red;--sp-2:9px}',0)", "CSS.registerProperty({syntax:'*',inherits:false,name:'--sp-2'})", "CSS.registerProperty({['name']:'--sp-2',syntax:'*'})", "el.style.setProperty?.('--sp-2','9px')", "el.style.setProperty//x\n('--sp-2','9px')", "el.setAttribute('style','--sp-2:9px')", "el.style='--sp-2:9px'", "sheet.replace(':root{--sp-2:9px}')", "sheet.addRule(':root','--sp-2:9px')", "styleEl.textContent=':root{--sp-2:9px}'", "el.innerHTML='<style>:root{--sp-2:9px}</style>'", "el.style='color:red;--sp-2:9px'", "el.setAttribute?.('style','--sp-2:9px')", "el.style['setProperty']//x\n('--sp-2','9px')", "el.style.setProperty?.//x\n('--sp-2','9px')", "el.style.setProperty//x\r\n('--sp-2','9px')", "styleEl.textContent='@property --sp-2{syntax:\"*\";inherits:false}'", "el.innerHTML='<style>@property --sp-2{syntax:\"*\";inherits:false}</style>'", 'sheet.insertRule("@PROPERTY --sp-2{syntax:*}",0)', 'sheet.insertRule("@property/**/--sp-2{syntax:*}",0)', "el.insertAdjacentHTML('beforeend','<style>:root{--sp-2:9px}</style>')", "el.outerHTML='<div style=\"--sp-2:9px\">'", "document.write('<style>:root{--sp-2:9px}</style>')", "styleEl.innerText=':root{--sp-2:9px}'", "styleEl.append(':root{--sp-2:9px}')", "el.setAttribute('STYLE','--sp-2:9px')", "el.setAttributeNS(null,'style','--sp-2:9px')", "el.style.cssText='" + 'color:red;'.repeat(40) + "--sp-2:9px'", "CSS.registerProperty({syntax:'" + 'x'.repeat(220) + "',name:'--sp-2'})", "(el.style.setProperty)('--sp-2','9px')", "(CSS.registerProperty)({name:'--sp-2',syntax:'*'})", "CSS.registerProperty({get name(){return '--sp-2'},syntax:'*',inherits:false})", "CSS.registerProperty({name:('--sp-2'),syntax:'*'})", "CSS.registerProperty({['name']:('--sp-2')})", "CSS.registerProperty({get name(){return('--sp-2')}})", "CSS.registerProperty({get ['name'](){return '--sp-2'}})", "CSS.registerProperty({syntax:'*',get ['na'+'me'](){return '--sp-2'}})", "((el.style.setProperty))('--sp-2','9px')", "((el.style['setProperty']))?.('--sp-2','9px')", "CSS.registerProperty({name://x\n'--sp-2',syntax:'*'})", String.raw`sheet.insertRule('@property\t--sp-2{syntax:"*"}',0)`, String.raw`el.style.cssText='--sp-2\t:9px'`, String.raw`el.style.cssText='--sp-2\f:9px'`, "const n='--sp-2';el.style.setProperty(n,'9px')", "el.style.setProperty.call(el.style,'--sp-2','9px')", "el.style.setProperty(...['--sp-2','9px'])", "const f=el.style.setProperty.bind(el.style);f('--sp-2','9px')", "const o={name:'--sp-2',syntax:'*'};CSS.registerProperty(o)", "Reflect.apply(el.style.setProperty,el.style,['--sp-2','9px'])", "el.style.setProperty(String.fromCharCode(0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty(String.fromCodePoint(45,45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCodePoint(0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty(String.fromCharCode(...[0x2d,0x2d,0x73,0x70,0x2d,0x32]),'9px')", "CSS.registerProperty({name:String.fromCharCode(0x2d,0x2d,0x73,0x70,0x2d,0x32),syntax:'*'})", "el.style.setProperty(String.fromCharCode (0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty(String.fromCharCode(/*x*/0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty(String.fromCharCode?.(0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty((String.fromCharCode)(0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty(String.fromCharCode.apply(null,[0x2d,0x2d,0x73,0x70,0x2d,0x32]),'9px')", "el.style.setProperty(String['fromCharCode'](0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "const f=String.fromCharCode;el.style.setProperty(f(0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')", "const a=[0x2d,0x2d,0x73,0x70,0x2d,0x32];el.style.setProperty(String.fromCharCode(...a),'9px')", "el.style.setProperty(String.fromCharCode(0x2d,44+1,0x73,0x70,0x2d,0x32),'9px')", "el.style.setProperty(String.fromCharCode(45.0,45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCharCode('45','45','115','112','45','50'),'9px')", String.raw`el.style.setProperty(String.fromChar\u0043ode(0x2d,0x2d,0x73,0x70,0x2d,0x32),'9px')`, "el.style.setProperty([0x2d,0x2d,0x73,0x70,0x2d,0x32].map(c=>String.fromCharCode(c)).join(''),'9px')", "el.style.setProperty(new TextDecoder().decode(new Uint8Array([45,45,115,112,45,50])),'9px')", "el.style.setProperty(String.fromCharCode(45 /*x*/,45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCharCode(45,/*x*/45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCharCode(45-0,45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCharCode((45),45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCharCode(90/2,45,115,112,45,50),'9px')", "el.style.setProperty(String.fromCharCode(45*1,45,115,112,45,50),'9px')", "const f=String['fromCharCode'];el.style.setProperty(f(45,45,115,112,45,50),'9px')", "const {fromCharCode:f}=String;el.style.setProperty(f(45,45,115,112,45,50),'9px')", "let f;f=String.fromCharCode;el.style.setProperty(f(45,45,115,112,45,50),'9px')", "el.style.setProperty(new TextDecoder('utf-8').decode(new Uint8Array([45,45,115,112,45,50])),'9px')", "el.style.setProperty(new TextDecoder().decode(Uint8Array.from([45,45,115,112,45,50])),'9px')"]) assert.equal(spJsHit(hit), true, 'JS 重定義 --sp-2 要被抓到：' + hit)
  for (const miss of ["el.style.setProperty('--sp-22','9px')", "el.style.setProperty('--brand','var(--sp-2)')", "const x = 'padding:var(--sp-2)'", "el.style.setProperty('--sp-2é','9px')", "CSS.registerProperty({name:'--sp-2é',syntax:'*'})", 'sheet.insertRule("@property --sp-2é{syntax:*}",0)', 'sheet.insertRule("@property --sp-2-foo{syntax:*}",0)', "el.style.cssText='color:red;--sp-2é:9px'", "el.style.cssText='---sp-2:9px'", "el.style.cssText='--x--sp-2:9px'", "// el.style.setProperty('--sp-2','9px') 說明", "resetProperty('--sp-2')", "unregisterProperty({name:'--sp-2'})", "CSS.registerProperty({rename:'--sp-2'})", "const s='x'// --sp-2:9px 說明", "el.$setProperty('--sp-2','9px')", "el.$registerProperty({name:'--sp-2'})", "CSS.registerProperty({$name:'--sp-2'})", "ésetProperty('--sp-2','9px')", "CSS.registerProperty({éname:'--sp-2'})", "el['-setProperty']('--sp-2','9px')", "CSS.registerProperty({$getname(){return '--sp-2'}})", "CSS.registerProperty({égetname(){return '--sp-2'}})", "CSS.registerProperty({'-getname'(){return '--sp-2'}})", "CSS.registerProperty({$get['name'](){return '--sp-2'}})", "el.style.getPropertyValue('--sp-2')", "el.style.setProperty('--brand','var( --sp-2 )')"]) assert.equal(spJsHit(miss), false, '不是重定義 --sp-1～--sp-5 不誤殺：' + miss)
  assert.equal(spDefinitions(':root{--sp-2:8px;--sp-2:9px}').length, 2); assert.deepEqual(spDefinitions('/* --sp-2:9px */ .a{padding:var(--sp-2)}'), [])
  assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp-2{syntax:"<length>";inherits:false;initial-value:8px;initial-value:9px}'), [{ token: '--sp-2', value: '8px' }, { token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('/* @property --sp-2{initial-value:9px} */ .a{padding:var(--sp-2)}'), []); assert.deepEqual(spDefinitions('.a{content:"/*"} :root{--sp-2:9px} .b{content:"*/"}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(".a{content:'/*'} @property --sp-2{initial-value:9px} .b{content:'*/'}"), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('/* " */ :root{--sp-2:9px} /* \' */'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('.a{content:";--sp-2:9px"}'), []); assert.deepEqual(spDefinitions('.a{background:url(/*)} :root{--sp-2:9px} .b{background:url(*/)}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions(':root{--sp\\-2:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp\\-2{initial\\-value:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(spDefinitions('@property/**/--sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('\uFEFF@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('<!--@property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}-->'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('.x{} --> @property --sp-2{syntax:"<length>";inherits:false;initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('.a{content:"<!-- @property --sp-2{initial-value:9px} -->"}'), []); assert.deepEqual(spDefinitions('/* <!-- --> */ @property --sp-2{initial-value:9px}'), [{ token: '--sp-2', value: '9px' }]); assert.deepEqual(spDefinitions('@property --sp-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '無 initial-value 的 @property 註冊會掏空間距 token，算重定義'); assert.deepEqual(spDefinitions('@property --sp\\-2{syntax:"*";inherits:false}'), [{ token: '--sp-2', value: '' }], '跳脫寫法的無 initial-value @property 註冊也算重定義'); assert.deepEqual(spDefinitions('@property --sp-2é{syntax:"*";inherits:false}'), [], '非 ASCII 後綴是不同名字，不誤殺'); assert.deepEqual(spDefinitions('/* @property --sp-2{syntax:"*";inherits:false} */ .a{padding:var(--sp-2)}'), [], '註釋裡的假註冊不算重定義')
})
test('#2105 kit 間距：宣告數恰釘 32 條、等於 token 值的寫死 px 歸零、token 用處恰 24 處、剩餘寫死 px 恰四處（--btn-px 手機 14px、--why-gap 2px、hover-tip 箭頭 -5px、segmented -1px），新增或換值要在同一張 PR 更新守門', () => {
  const found = scan(read('ui/themes/base/kit.css'))
  assert.equal(found.decls.length, 32, `kit.css 間距宣告應恰為實測 32 條，掃到 ${found.decls.length} 條，新增宣告（scroll 間距、非 px 單位都算）要在同一張 PR 更新這支守門`); assert.deepEqual(found.exact, [], 'padding／margin／gap 裡 4／8／12／16／24px 要改 var(--sp-1)～var(--sp-5)（畫面規範第五節）')
  assert.deepEqual(found.decls, [{'prop': 'padding', 'value': '0 var(--btn-px)'}, {'prop': 'padding', 'value': '0 var(--sp-2)'}, {'prop': 'gap', 'value': 'var(--sp-2)'}, {'prop': 'gap', 'value': 'var(--sp-2)'}, {'prop': 'padding', 'value': 'var(--sp-2) var(--sp-3)'}, {'prop': 'margin', 'value': '0'}, {'prop': 'gap', 'value': 'var(--sp-2)'}, {'prop': 'margin', 'value': '0'}, {'prop': 'margin', 'value': '0'}, {'prop': 'gap', 'value': 'var(--sp-2)'}, {'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': 'var(--sp-2) var(--sp-3)'}, {'prop': 'margin', 'value': '0 var(--sp-3) 0 var(--sp-1)'}, {'prop': 'padding', 'value': '0'}, {'prop': 'margin-top', 'value': 'var(--why-gap)'}, {'prop': 'padding', 'value': '0'}, {'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': 'var(--sp-1) 0'}, {'prop': 'padding', 'value': '0 var(--sp-4)'}, {'prop': 'padding', 'value': '0 var(--sp-1)'}, {'prop': 'margin', 'value': '0'}, {'prop': 'padding', 'value': 'var(--sp-2) var(--sp-3)'}, {'prop': 'gap', 'value': 'var(--sp-2)'}, {'prop': 'gap', 'value': 'var(--sp-1)'}, {'prop': 'padding', 'value': 'var(--sp-2) var(--sp-3)'}, {'prop': 'margin', 'value': '0'}, {'prop': 'gap', 'value': 'var(--sp-2)'}, {'prop': 'margin-top', 'value': 'var(--sp-1)'}, {'prop': 'padding', 'value': 'var(--sp-1) var(--sp-2)'}, {'prop': 'margin-left', 'value': '-5px'}, {'prop': 'margin-left', 'value': '0'}, {'prop': 'margin-left', 'value': '-1px'}], 'kit.css 間距宣告應恰為實測三十二條，換值或新增都要在同一張 PR 更新這支守門')
assert.deepEqual(boundSpacing(read('ui/themes/base/kit.css')), [['.asn-btn', ['padding:0 var(--btn-px)']], ['.asn-btn.lv-text', ['padding:0 var(--sp-2)']], ['.asn-actions', ['gap:var(--sp-2)']], ['.asn-confirm', ['gap:var(--sp-2)', 'padding:var(--sp-2) var(--sp-3)']], ['.asn-confirm-text', ['margin:0']], ['.asn-status', ['gap:var(--sp-2)', 'margin:0']], ['.asn-lead', ['margin:0']], ['.asn-note', ['gap:var(--sp-2)', 'margin:0']], ['.asn-note-banner', ['padding:var(--sp-2) var(--sp-3)']], ['.asn-help', ['margin:0 var(--sp-3) 0 var(--sp-1)', 'padding:0']], ['.asn-why', ['margin-top:var(--why-gap)']], ['.asn-more-btn', ['padding:0']], ['.asn-more-list', ['margin:0', 'padding:var(--sp-1) 0']], ['.asn-more-item', ['padding:0 var(--sp-4)']], ['.asn-tag-fail', ['padding:0 var(--sp-1)']], ['.ln-list', ['margin:0', 'padding:var(--sp-2) var(--sp-3)', 'gap:var(--sp-2)']], ['.ln-row', ['gap:var(--sp-1)', 'padding:var(--sp-2) var(--sp-3)']], ['.ln-line,.ln-sub', ['margin:0']], ['.ln-acts', ['gap:var(--sp-2)', 'margin-top:var(--sp-1)']], ['.asn-hover-tip', ['padding:var(--sp-1) var(--sp-2)']], ['.asn-hover-tip::after', ['margin-left:-5px']], ['.asn-hover-tip.at-end::after', ['margin-left:0']], ['.asn-segmented .asn-seg', ['margin-left:-1px']]], 'kit.css 三十二條間距宣告應恰綁在頂層二十三個選擇器上（順序與值都算），搬選擇器、對調 class 名、包 @media print 都要在同一張 PR 更新這支守門'); assert.deepEqual(boundSpacing('.a{gap:var(--sp-2)}.b{padding:0}'), [['.a', ['gap:var(--sp-2)']], ['.b', ['padding:0']]], '頂層真規則的選擇器綁定要通過'); for (const fake of ['@media print{.a{gap:var(--sp-2)}}', '@supports (display:grid){.a{gap:var(--sp-2)}}', '.a{&:hover{gap:var(--sp-2)}}', '/* .a{gap:var(--sp-2)} */ .b{color:red}', '.x{content:".a{gap:var(--sp-2)}"}']) assert.deepEqual(boundSpacing(fake), [], '包裹、巢狀、註釋／字串偽造的間距規則不算頂層綁定：' + fake.slice(0, 32))
assert.notDeepEqual(boundSpacing('.b{gap:var(--sp-2)}.a{padding:0}'), [['.a', ['gap:var(--sp-2)']], ['.b', ['padding:0']]], '對調兩個 class 選擇器名不算綁定'); assert.notDeepEqual(boundSpacing('.a{padding:0}.b{gap:var(--sp-2)}'), [['.a', ['gap:var(--sp-2)']], ['.b', ['padding:0']]], '間距宣告搬到別的選擇器不算綁定')
  assert.equal(found.tokenUses, 24, `間距 token 用處應恰為實測 24 處，掃到 ${found.tokenUses} 處，遷移或新增要在同一張 PR 更新這支守門`)
  assert.deepEqual(found.px.map(d => [d.px, d.via ?? null]), [['14px', '--btn-px'], ['2px', '--why-gap'], ['5px', null], ['1px', null]], 'kit.css 間距寫死 px 應恰為實測四處（間接引用 --btn-px／--why-gap 與直接 -5px／-1px），換值或新增都要在同一張 PR 更新這支守門')
  assert.doesNotMatch(maskCommentsAndStrings(read('ui/themes/base/kit.css')), /@import(?![\w-])/i, 'kit.css 不應以 @import 帶入未掃的樣式，新增要在同一張 PR 更新這支守門'); assert.doesNotMatch(maskCommentsAndStrings(read('ui/themes/base/kit.css')), /@property(?![\w-])/i, 'kit.css 不應以 @property 註冊間接變數（無 initial-value 會改繼承、customProps 恰釘看不到），新增要在同一張 PR 更新這支守門'); assert.doesNotMatch(maskCommentsAndStrings(read('ui/themes/base/kit.css')), /(?:^|[;{}])\s*all\s*:/i, 'kit.css 不應以 all:unset／initial／revert 重置間距宣告，新增要在同一張 PR 更新這支守門'); assert.match(maskCommentsAndStrings('.a{all:unset}'), /(?:^|[;{}])\s*all\s*:/i, 'all:unset 要被抓到'); assert.doesNotMatch(maskCommentsAndStrings('/* @property --btn-px{syntax:"*";inherits:false} */ .a{padding:0}'), /@property(?![\w-])/i, '註釋裡的假 @property 不誤殺'); assert.match(maskCommentsAndStrings('@\\70roperty --btn-px{syntax:"*";inherits:false}'), /@property(?![\w-])/i, '跳脫 @property 遮罩後要認出')
  assert.deepEqual([...customProps(read('ui/themes/base/kit.css')).entries()], [['--sp-1', ['4px']], ['--sp-2', ['8px']], ['--sp-3', ['12px']], ['--sp-4', ['16px']], ['--sp-5', ['24px']], ['--fs-1', ['11px', '12px']], ['--fs-2', ['12px', '14px']], ['--fs-3', ['14px', '16px']], ['--fs-4', ['16px', '18px']], ['--btn-h', ['28px', '40px', '44px']], ['--menu-h', ['28px', '44px']], ['--btn-px', ['var(--sp-3)', '14px']], ['--btn-radius', ['4px']], ['--kit-ok', ['#2e7d32']], ['--kit-fail', ['#b3261e']], ['--kit-current', ['#4b5058']], ['--radius-1', ['4px']], ['--shadow-pop', ['0 4px 14px rgba(0,0,0,.18)']], ['--kit-warn', ['#a86f00']], ['--kit-warn-line', ['#d9b25a']], ['--kit-toast-bg', ['#1c2430']], ['--kit-toast-fg', ['#fff']], ['--why-fs', ['12px']], ['--why-gap', ['2px']], ['--kit-relogin-bg', ['#ffd84d']], ['--kit-relogin-fg', ['#3b2c00']], ['--kit-relogin-line', ['#c79a00']], ['--btn-line', ['#7a9ec4', 'var(--line)']], ['--btn-fg', ['var(--title-fg)', 'var(--fg)']], ['--btn-bg', ['linear-gradient(#fdfeff 0 45%,#dfeaf6 50%,#eaf2fb)', 'var(--panel)']], ['--btn-bg-hover', ['linear-gradient(#f2f9ff 0 45%,#bfe0fb 50%,#d8ecfc)', 'var(--panel)']], ['--btn-primary-line', ['#1a5fa8', 'var(--accent)']], ['--btn-primary-bg', ['linear-gradient(#4a93de 0 45%,#1a6cc4 50%,#2b7fd3)', 'var(--accent)']], ['--btn-primary-bg-hover', ['linear-gradient(#3f86d0 0 45%,#145da9 50%,#2371bd)', 'var(--accent)']], ['--btn-danger-bg', ['linear-gradient(#fff4f3 0 45%,#f5cbc7 50%,#fbe1de)', 'var(--panel)']], ['--btn-danger-bg-hover', ['linear-gradient(#ffeceb 0 45%,#f0b2ac 50%,#f8d3cf)', 'var(--panel)']], ['--btn-danger-line-hover', ['#8c1d16', 'var(--accent)']], ['--hover-tip-bg', ['#2b2f36']], ['--hover-tip-fg', ['#ffffff']]], 'kit.css 自訂變數定義應恰為實測 39 個（一般定義與 @property initial-value 都算，含 --sp-1～--sp-5 本身與 --btn-px／--why-gap 間接間距），新增間接間距變數定義或改值（別檔引用也會繞過尺度）要在同一張 PR 更新這支守門')
  const radiusScanSpacing = css => scanRadius(css).spacing.map(d => d.prop)
  assert.deepEqual(radiusScanSpacing(read('ui/themes/base/kit.css')), ['padding', 'padding', 'gap', 'gap', 'padding', 'margin', 'gap', 'margin', 'margin', 'gap', 'margin', 'padding', 'margin', 'padding', 'margin-top', 'padding', 'margin', 'padding', 'padding', 'padding', 'margin', 'padding', 'gap', 'gap', 'padding', 'margin', 'gap', 'margin-top', 'padding', 'margin-left', 'margin-left', 'margin-left'], 'kit.css 共用圓角掃描器認的間距宣告（padding／margin／gap 含廠商前綴、border-spacing、shape-margin 含 -webkit-border-vertical/horizontal-spacing，後兩族與廠商前綴共用間距掃描器不掃）應恰為實測三十二處，新增要在同一張 PR 更新這支守門')
  assert.deepEqual(radiusScanSpacing('.x{-webkit-padding-start:8px;-moz-margin-start:8px;-WEBKIT-PADDING-END:8px}'), ['-webkit-padding-start', '-moz-margin-start', '-webkit-padding-end'], '廠商前綴間距宣告要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('.x{border-spacing:8px;shape-margin:8px;-webkit-border-vertical-spacing:8px;-webkit-border-horizontal-spacing:8px}'), ['border-spacing', 'shape-margin', '-webkit-border-vertical-spacing', '-webkit-border-horizontal-spacing'], 'border-spacing／shape-margin 家族要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('.x{-\\77 ebkit-padding-start:8px;border-sp\\61 cing:8px;shape-m\\61 rgin:8px;-webkit-border-vertical-sp\\61 cing:8px}'), ['-webkit-padding-start', 'border-spacing', 'shape-margin', '-webkit-border-vertical-spacing'], '跳脫寫法也要被恰釘抓到'); assert.deepEqual(radiusScanSpacing('/* .x{-webkit-padding-start:8px;border-spacing:8px;shape-margin:8px} */ .y{color:red}'), [], '註釋裡的假宣告不算命中')
  assert.deepEqual([...customProps('.a{--pad:8px}').entries()], [['--pad', ['8px']]], '間接間距變數一般定義要被恰釘抓到'); assert.deepEqual([...customProps('@property --pad{initial-value:8px}').entries()], [['--pad', ['8px']]], '間接間距變數以 @property initial-value 定義也要被恰釘抓到'); assert.deepEqual([...customProps('.a{--p\\61 d:8px}').entries()], [['--pad', ['8px']]], '跳脫變數名的間接定義也要被恰釘抓到')
  assert.match(maskCommentsAndStrings('@\\69mport "evil.css";'), /@import(?![\w-])/i, '跳脫 @import 遮罩後要認出'); assert.match(maskCommentsAndStrings('@impor\\74 "evil.css";'), /@import(?![\w-])/i); assert.doesNotMatch(maskCommentsAndStrings('/* @import "evil.css" */ .a{color:red}'), /@import(?![\w-])/i, '註釋裡的假 @import 不算命中')
})
test('#2105 間距掃描規則：只看 padding／margin／gap／grid-gap／scroll 間距與廠商前綴邏輯別名／border-spacing／shape-margin，只有真 var(--sp-1)～var(--sp-5) 的備援值不算寫死，其他 var() 備援與 calc() 裡的照算，屬性與 px 大小寫、小數與科學記號寫法正規化後比對，自訂變數間接寫死追定義、假 var（含標點前綴）不豁免、JS 空白（NBSP／U+2028／U+3000）不算 CSS 空白、`)`／`/` 前置的真 var 照計、巢狀規則 } 後第一條宣告照掃', () => {
  assert.deepEqual(scan('.probe{-webkit-padding-start:8px;-moz-padding-start:12px;border-spacing:16px}').decls.map(d => d.prop), ['-webkit-padding-start', '-moz-padding-start', 'border-spacing'], '廠商前綴邏輯別名與 border-spacing 要進宣告恰釘'); assert.deepEqual(scan('.a{-webkit-margin-before:4px;-ms-margin-start:12px;-o-padding-end:16px;-webkit-border-vertical-spacing:8px;shape-margin:16px;-webkit-shape-margin:4px}').exact.map(d => d.px), ['4px', '12px', '16px', '8px', '16px', '4px'], '通用廠商前綴、border-spacing 家族與 shape-margin 都要掃'); assert.deepEqual(scan('.a{-webkit-padding-st\\61rt:8px}').exact.map(d => d.px), ['8px'], '跳脫寫法的廠商前綴間距別名也要掃'); assert.deepEqual(scan('.a{--webkit-padding-start:8px;--border-spacing:12px}').decls, [], '自訂變數不是間距宣告，不誤殺')
  assert.deepEqual(scan('.a{padding:8px 10px;margin-top:4px;gap:6px}').exact.map(d => d.px), ['8px', '4px']); assert.deepEqual(scan('.a{padding:12PX;margin:4.0px;gap:16.00Px;row-gap:24.000pX}').exact.map(d => d.px), ['12PX', '4.0px', '16.00Px', '24.000pX'])
  assert.deepEqual(scan('.a{padding:12.5px;margin:4.5PX;gap:8.1px}').exact, [])
  assert.deepEqual(scan('.a{padding:12e0px;margin:1.2e1px;gap:.12e2px;row-gap:1200e-2px}').exact.map(d => d.px), ['12e0px', '1.2e1px', '.12e2px', '1200e-2px'])
  assert.deepEqual(scan('.a{padding:12E+0PX;margin:.4e1px;gap:400e-2px;row-gap:0.16e2px}').exact.map(d => d.px), ['12E+0PX', '.4e1px', '400e-2px', '0.16e2px'])
  assert.deepEqual(scan('.a{padding:var(--x,12e0px);margin:calc(12e0px);gap:var(--sp-3,12e0px)}').exact.map(d => d.px), ['12e0px', '12e0px'])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px;gap:.125e2px}').exact, [])
  assert.deepEqual(scan('.a{padding:12.5e0px;margin:125e-1px;gap:.125e2px}').px.map(d => d.px), ['12.5e0px', '125e-1px', '.125e2px'])
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX}').exact.map(d => d.px), ['12px', '4PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-2,8px) var(--sp-3);border:8px solid red;font-size:12px;width:16px}').exact, [])
  assert.deepEqual(scan('.a{padding:VAR( --sp-3 , 12px )}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--sp-2,calc(8px + 4px))}').exact, [])
  assert.deepEqual(scan('.a{padding:var(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--x,4.0PX)}').exact.map(d => d.px), ['4.0PX'])
  assert.deepEqual(scan('.a{padding:var(--sp-6,12px);margin:var(--sp-22,8px);gap:var(--brand-gap,16px)}').exact.map(d => d.px), ['12px', '8px', '16px'])
  assert.deepEqual(scan('.a{padding:var(--x,calc(8px))}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:var(--x,var(--sp-2,8px))}').exact, [])
  assert.deepEqual(scan('.a{padding:calc(8px + env(safe-area-inset-top,0px)) 10px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:calc(env(safe-area-inset-top,0px) + var(--sp-5)) 20px}').exact, [])
  assert.equal(scan('.a{gap:var(--sp-2);margin:0 var(--sp-3)}').tokenUses, 2)
  assert.equal(scan('.a{gap:VAR(--sp-2,8px);margin:var(--x,12px)}').tokenUses, 1)
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{gap:6px}').exact, [])
  assert.deepEqual(scan('.a{row-gap:8px;column-gap:12px;margin-inline-start:4px}').exact.map(d => d.px), ['8px', '12px', '4px'])
  assert.deepEqual(scan('.a{margin:-8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{grid-gap:8px;grid-row-gap:12px;grid-column-gap:4px;GRID-GAP:16PX}').exact.map(d => d.px), ['8px', '12px', '4px', '16PX'])
  assert.deepEqual(scan('.a{scroll-margin-top:8px;scroll-padding-bottom:12PX;SCROLL-PADDING:4px}').exact.map(d => d.px), ['8px', '12PX', '4px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:var(--pad2);--pad2:1.6e1px;padding:var(--pad)}').exact.map(d => d.px), ['1.6e1px'])
  assert.deepEqual(scan('.a{--pad:6px}.b{--pad:8px;padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{--pad:var(--pad);padding:var(--pad,6px)}').exact, [])
  assert.deepEqual(scan('.a{--pad:var(--sp-3,12px);padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pad:8PX;padding:calc(VAR( --pad ) + 2px)}').exact.map(d => d.px), ['8PX'])
  assert.deepEqual(scan('.a{padding:xvar(--sp-2,12px);margin:my-var(--sp-3,8px)}').exact.map(d => d.px), ['12px', '8px'])
  assert.equal(scan('.a{padding:xvar(--sp-2);margin:my-var(--sp-3)}').tokenUses, 0)
  assert.deepEqual(spacingTokenClasses('.g{padding:var(--sp-6)} .h{padding:xvar(--sp-2)} .i{padding:var(--SP-3)} .j{padding:var(--sp-22)}'), [])
  assert.deepEqual(scan('.a{&:hover{color:red} padding:8px}').exact.map(d => d.px), ['8px']); assert.deepEqual(scan('.a{&:hover{} --pad:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(spDefinitions('.a{&:hover{} --sp-2:9px}'), [{ token: '--sp-2', value: '9px' }])
  assert.deepEqual(scan('.a{padding:.var(--sp-2,12px);margin:#var(--sp-3,8px);gap:!var(--sp-1,4px);row-gap:calc(1px+var(--sp-2,16px))}').exact.map(d => d.px), ['12px', '8px', '4px', '16px'])
  assert.equal(scan('.a{padding:.var(--sp-2);margin:#var(--sp-3);gap:!var(--sp-1);row-gap:calc(1px+var(--sp-2))}').tokenUses, 0); assert.deepEqual(spacingTokenClasses('.a{padding:.var(--sp-2)} .b{margin:#var(--sp-3)} .c{gap:!var(--sp-1)} .d{padding:calc(1px+var(--sp-2))}'), [])
  assert.equal(scan('.a{padding:calc(2*var(--sp-2));margin:var(--x,var(--sp-3,12px))}').tokenUses, 2); assert.deepEqual(scan('.a{padding:calc(2*var(--sp-2,8px));margin:var(--x,var(--sp-3,12px))}').exact, []); assert.deepEqual(spacingTokenClasses('.a{padding:calc(2*var(--sp-2))} .b{margin:var(--x,var(--sp-3))}'), ['a', 'b']);   assert.deepEqual(scan('.a{padding:var(--sp-2\u00a0,12px);margin:var(\u00a0--sp-3,8px);gap:\u00a0var(--sp-1,4px)}').exact.map(d => d.px), ['12px', '8px', '4px']); assert.equal(scan('.a{padding:var(--sp-2\u00a0,12px);margin:var(\u00a0--sp-3,8px);gap:\u00a0var(--sp-1,4px)}').tokenUses, 0); assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-2\u00a0,12px)} .b{margin:var(\u00a0--sp-3,8px)} .c{gap:\u00a0var(--sp-1,4px)}'), []); assert.deepEqual(scan('.a{--pad:\u00a0var(--sp-2,12px);padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(scan('.a{padding:var(--sp-2\u2028,12px);margin:var(--sp-3\u3000,8px)}').exact.map(d => d.px), ['12px', '8px']); assert.equal(scan('.a{padding:var(--sp-2\u2028,12px);margin:var(--sp-3\u3000,8px)}').tokenUses, 0); assert.deepEqual(scan('.a{padding:var(\t--sp-2\n,\f12px)}').exact, []); assert.equal(scan('.a{padding:var(\t--sp-2\n,\f12px)}').tokenUses, 1); assert.equal(scan('.a{padding:var(--sp-1)var(--sp-2,12px);margin:calc(16px/var(--sp-2,8px))}').tokenUses, 3); assert.deepEqual(scan('.a{padding:var(--sp-1)var(--sp-2,12px);margin:calc(16px/var(--sp-2,8px))}').exact.map(d => d.px), ['16px']); assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-1)var(--sp-2)} .b{margin:calc(16px/var(--sp-2))}'), ['a', 'b'])
  assert.deepEqual(scan('.a{padding:évar(--sp-2,12px);margin:Évar(--sp-3,8px);gap:中var(--sp-1,4px)}').exact.map(d => d.px), ['12px', '8px', '4px'])
  assert.equal(scan('.a{padding:évar(--sp-2);margin:calc(var(--sp-3,12px))}').tokenUses, 1)
  assert.deepEqual(spacingTokenClasses('.k{padding:évar(--sp-2)} .l{gap:中var(--sp-3)} .m{margin:var(--sp-1)}'), ['m'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@PROPERTY --pad{INITIAL-VALUE:1.2e1PX;syntax:"<length>";inherits:false} .a{padding:calc(var(--pad) + 2px)}').exact.map(d => d.px), ['1.2e1PX'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:6px} @property --pad{syntax:"<length>";inherits:false;initial-value:8px} .a{padding:var(--pad)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('@property --pad{syntax:"<length>";inherits:false;initial-value:6px;INITIAL-VALUE:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@property --pad{syntax:"*";inherits:false} .a{padding:var(--pad,12px);margin:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('/* @property --pad{initial-value:12px} */ .a{padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{--pád:12px;padding:var(--pád)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('@property --pád{syntax:"<length>";inherits:false;initial-value:8px} .a{padding:var(--pád)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:e\u0301var(--sp-2,12px);margin:calc(évar(--sp-3,8px))}').exact.map(d => d.px), ['12px', '8px'])
  assert.deepEqual(scan('.a{gap:6px}@property --pad{syntax:"}";inherits:false;initial-value:12px} .b{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.A .B{padding:VAR(--sp-2)} .C{gap:var( --sp-1 )}'), ['A', 'B', 'C'])
  assert.deepEqual(spacingTokenClasses('.a .b{padding:var(--sp-2)} .c{gap:8px} .d,.e{margin:var(--sp-1)} @media (min-width:1px){.f{padding:var(--sp-3)}} /* .g{padding:var(--sp-4)} */'), ['a', 'b', 'd', 'e', 'f'])
  assert.equal(usesClass('location.search', 'search'), false); assert.equal(usesClass('<div class="asn-btn">', 'asn-btn'), true)
  assert.equal(usesClass("querySelector('.asn-btn')", 'asn-btn'), true); assert.equal(usesClass('asn-btn-x x-asn-btn', 'asn-btn'), false)
  assert.deepEqual(scan('.a{PADDING:12px;Margin-Top:4PX;GRID-GAP:8px;grid-row-gap:16px}').exact.map(d => d.px), ['12px', '4PX', '8px', '16px'])
  assert.deepEqual(spacingTokenClasses('.a{padding:VAR( --sp-2 )} .b{padding:var(--sp-6)} .c{gap:var(--sp-22)}'), ['a'])
  assert.deepEqual(scan('.a{content:"/*";padding:8px} .b{content:"*/"}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan(".a{content:'/*';margin:4px} .b{content:'*/'}").exact.map(d => d.px), ['4px'])
  assert.deepEqual(scan('.a{content:"\\"/*";padding:8px} .b{content:"*/"}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('/* " */ .a{padding:8px} /* \' */').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{content:"/*";--pad:12px} .b{content:"*/";padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{content:";--pad:12px";padding:var(--pad)}').exact, [])
  assert.deepEqual(scan('.a{content:";padding:8px"}').exact, [])
  assert.equal(scan('.a{padding:"var(--sp-2)"}').tokenUses, 0)
  assert.equal(scan('.a{padding:var(--sp-3) "var(--sp-2)";margin:var(--x,"var(--sp-1)")}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:"8px";margin:var(--x,"12px")}').px, [])
  assert.deepEqual(spacingTokenClasses('.a{content:"var(--sp-2)"} .b{padding:var(--sp-3)}'), ['b'])
  assert.deepEqual(spacingTokenClasses('.a{color:red;&:hover{padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover{color:red}padding:var(--sp-2)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp-2);&:hover{color:red}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{.b{padding:var(--sp-2)}}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover .b{margin:var(--sp-3)}}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a{@media (min-width:1px){padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('@media (min-width:1px){.a{&:hover{padding:var(--sp-2)}}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{&:hover{content:"{";padding:var(--sp-2)}}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.a{content:"{";padding:var(--sp-2)} .b{content:"}";margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a[data-x="{"]{padding:var(--sp-2)} .b[data-x="}"]{margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('.a[data-x="]{.b"]{padding:var(--sp-2)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('.é{padding:var(--sp-2)} .中{margin:var(--sp-3)} .aé中{padding:var(--sp-1)} .É{gap:var(--sp-4)}'), ['é', '中', 'aé中', 'É'])
  assert.equal(usesClass('<div class="é">', 'é'), true)
  assert.equal(usesClass('xé é中', 'é'), false)
  assert.deepEqual(scan('.a{content:"\\\\";padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(spacingTokenClasses('.a{.b{.c{padding:var(--sp-2)}}}'), ['a', 'b', 'c'])
  assert.deepEqual(spacingTokenClasses('.a{@supports (display:grid){padding:var(--sp-2)}} .b{@media (min-width:1px){color:red}margin:var(--sp-3)}'), ['a', 'b'])
  assert.deepEqual(spacingTokenClasses('@property --pad{initial-value:var(--sp-2)} .a{padding:var(--sp-3)}'), ['a'])
  assert.deepEqual(spacingTokenClasses('/* {.b{padding:var(--sp-2)}} */ .a{margin:var(--sp-3)}'), ['a'])
  assert.deepEqual(scan('.a{background:url(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:URL(/*);padding:8px} .b{background:Url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url(/*);--pad:12px} .b{background:url(*/);padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.equal(scan('.a{padding:url(var(--sp-2))}').tokenUses, 0)
  assert.equal(scan('.a{padding:url(var(--sp-2,8px))}').tokenUses, 0)
  assert.deepEqual(scan('.a{padding:url(var(--sp-2,8px))}').exact, [])
  assert.equal(scan('.a{padding:xurl(var(--sp-2));margin:my-url(var(--sp-3))}').tokenUses, 2)
  assert.deepEqual(spacingTokenClasses('.a{padding:xurl(var(--sp-2))}'), ['a'])
  assert.deepEqual(scan('.a{background:url("/*");padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url( "/*" );padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url( /* );padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url(a\\)/*);padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:u\\72l(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:\\75rl(/*);padding:8px} .b{background:url(*/)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:\\78 url(var(--sp-2))}').tokenUses, 1)
  assert.deepEqual(scan('.a{p\\61 dding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{padding:v\\61r(--sp-2,8px)}').exact, [])
  assert.equal(scan('.a{padding:v\\61r(--sp-2,8px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:v\\61r(--x,12px)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var(--sp\\-2,8px)}').exact, [])
  assert.equal(scan('.a{padding:var(--sp\\-2,8px)}').tokenUses, 1)
  assert.deepEqual(spacingTokenClasses('.a{padding:var(--sp\\-2)}'), ['a'])
  assert.deepEqual(scan('.a{--p\\61 d:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--pad:12px;padding:var(--p\\61 d)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.asn\\-btn{padding:var(--sp-2)}'), ['asn-btn'])
  assert.deepEqual(scan('.a{padding:8\\70 x;margin:8p\\78}').exact.map(d => d.px), ['8px', '8px'])
  assert.deepEqual(scan('@\\70 roperty --pad{initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{--p\\e1 d:12px;padding:var(--pád)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(spacingTokenClasses('.\\31 23{padding:var(--sp-2)}'), ['123'])
  assert.deepEqual(scan('.a{padding\\:8px}').px, [])
  assert.deepEqual(scan('.a{--x:1\\;padding:8px}').exact, [])
  assert.deepEqual(spacingTokenClasses('.a\\.b{padding:var(--sp-2)}'), ['a.b'])
  assert.deepEqual(spacingTokenClasses('.a\\{x{padding:var(--sp-2)}'), ['a{x'])
  for (const [css, html] of [['.a\\.b', 'a.b'], ['.a\\:b', 'a:b'], ['.a\\2e b', 'a.b']]) {
    const [cls] = spacingTokenClasses(`${css}{padding:var(--sp-2)}`)
    assert.equal(cls, html)
    assert.equal(usesClass(`<div class="${html}">`, cls), true)
    assert.equal(usesClass(`<div class="${html}-x">`, cls), false)
    assert.equal(usesClass(`<div class="x${html}">`, cls), false)
    assert.equal(usesClass(`<div class="${html}c">`, cls), false)
  }
  assert.equal(usesClass('<div class="a b">', spacingTokenClasses('.a\\.b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}'), ['a\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}'), ['a\uE02Eb'])
  assert.equal(usesClass('<div class="a\uE02Eb">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), true)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="a\uE02Eb-x">', spacingTokenClasses('.a\uE02Eb{padding:var(--sp-2)}')[0]), false)
  assert.equal(usesClass('<div class="xa\uE02Eb">', spacingTokenClasses('.a\\e02e b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a\\.b{padding:var(--sp-2)} .a\uE02Eb{margin:var(--sp-3)}'), ['a.b', 'a\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a�b{padding:var(--sp-2)}'), ['a�b'])
  assert.deepEqual(spacingTokenClasses('.a\\fffd b{padding:var(--sp-2)}'), ['a�b'])
  assert.equal(usesClass('<div class="a�b">', spacingTokenClasses('.a�b{padding:var(--sp-2)}')[0]), true)
  assert.equal(usesClass('<div class="a.b">', spacingTokenClasses('.a\\fffd b{padding:var(--sp-2)}')[0]), false)
  assert.deepEqual(spacingTokenClasses('.a�\uE02Eb{padding:var(--sp-2)}'), ['a�\uE02Eb'])
  assert.deepEqual(spacingTokenClasses('.a\\.�b{padding:var(--sp-2)}'), ['a.�b'])
  assert.deepEqual(spacingTokenClasses('.a�\\.b{padding:var(--sp-2)}'), ['a�.b'])
  assert.deepEqual(scan('.a{background:\\/*;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:\\2f *;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:url (/*);padding:8px} .b{background:url (*/)}').exact, [])
  assert.deepEqual(scan('.a{background:url(/*x*/"/*");padding:8px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:url(/*x*/var(--sp-2))}').tokenUses, 0)
  assert.equal(scan('.a{padding:var(--sp\\2d 2)}').tokenUses, 1)
  assert.deepEqual(scan('.a{p\\000061dding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('.a{background:/\\*;padding:8px}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan('@property/**/--pad{initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding:var/**/(--sp-2,8px)}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:var/**/(--sp-2,8px)}').tokenUses, 0)
  assert.deepEqual(spacingTokenClasses('.a{padding:var/**/(--sp-2)}'), [])
  assert.deepEqual(scan('.a{--pad/**/:12px;padding:var(--pad)}').exact.map(d => d.px), ['12px'])
  assert.deepEqual(scan('.a{padding/**/:8px}').exact.map(d => d.px), ['8px'])
  assert.equal(scan('.a{padding:var(--sp-2/**/,8px)}').tokenUses, 1)
  assert.deepEqual(scan('.a{padding:var(--sp-2/**/,8px)}').exact, [])
  assert.deepEqual(spacingTokenClasses('.a[class~="b"]{padding:var(--sp-2)}'), ['a', 'b']); assert.deepEqual(spacingTokenClasses('[class~="a"]{padding:var(--sp-2)} [class~=b]{margin:var(--sp-1)} [class="c d"]{gap:var(--sp-3)} [cl\\61ss~="e"]{padding:var(--sp-2)} [CLASS~="f" i]{margin:var(--sp-4)}'), ['a', 'b', 'c', 'd', 'e', 'f']); assert.deepEqual(spacingTokenClasses('[data-class~="a"]{padding:var(--sp-2)} [class^="b"]{margin:var(--sp-1)}'), []); assert.deepEqual(spacingTokenClasses(':root{--pad:var(--sp-2)} .a{padding:var(--pad)}'), ['a']); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--pad);--pad:var(--sp-2)} .a{padding:var(--p1)}'), ['a']); assert.deepEqual(spacingTokenClasses('.a{padding:var(--x,var(--pad))} :root{--pad:var(--sp-2)}'), ['a']); assert.deepEqual(spacingTokenClasses('.theme{--pad:var(--sp-2)} .a{padding:var(--pad)}'), ['theme', 'a']); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--p2);--p2:var(--p1)} .a{padding:var(--p1)}'), []); assert.deepEqual(spacingTokenClasses('@property --pad{initial-value:var(--sp-2)} .a{padding:var(--pad)}'), ['a']); assert.deepEqual(spacingTokenClasses('.\u0130{padding:var(--sp-2)}'), ['\u0130']); assert.equal(usesClass('<div class="\u0130">', spacingTokenClasses('.\u0130{padding:var(--sp-2)}')[0]), true); assert.equal(usesClass('<div class="a">', spacingTokenClasses('.A{padding:var(--sp-2)}')[0]), true); assert.deepEqual(scan('\uFEFF@property --pad{syntax:"<length>";inherits:false;initial-value:12px} .a{padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(scan('<!-- @property --pad{syntax:"<length>";inherits:false;initial-value:12px} --> .a{padding:var(--pad)}').exact.map(d => d.px), ['12px']); assert.deepEqual(spacingTokenClasses('\uFEFF.a{padding:var(--sp-2)} <!-- .b{margin:var(--sp-1)} -->'), ['a', 'b']); assert.deepEqual(spacingTokenClasses('[class~="b"i]{padding:var(--sp-2)} [class="c"s]{margin:var(--sp-1)} [class~="d"I]{gap:var(--sp-3)} [svg|class~="e"i]{padding:var(--sp-4)} [class~="f"\\69]{margin:var(--sp-5)} [class~=\'g\'s]{gap:var(--sp-2)}'), ['b', 'c', 'd', 'e', 'f', 'g']); assert.deepEqual(spacingTokenClasses('[class~="b"x]{padding:var(--sp-2)} [class~="c" i x]{margin:var(--sp-1)}'), []); assert.deepEqual(spacingTokenClasses('[|class~=b i]{padding:var(--sp-2)} [|class~=c]{margin:var(--sp-1)} [|class=d s]{gap:var(--sp-3)}'), ['b', 'c', 'd']); assert.deepEqual(spacingTokenClasses('[|data-class~=b]{padding:var(--sp-2)} [||class~=c]{margin:var(--sp-1)} [|class~=d x]{gap:var(--sp-3)}'), []); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--p1,var(--sp-2))} .a{padding:var(--p1)}'), ['a']); assert.deepEqual(spacingTokenClasses(':root{--p1:var(--sp-2);--p1:8px} .a{padding:var(--p1)} :root{--p2:8px;--p2:var(--sp-3)} .b{margin:var(--p2)}'), ['a', 'b']); const dia2105 = (n, leaf) => { let css = `:root{--d0:${leaf}}`; for (let i = 1; i <= n; i++) css += `:root{--d${i}:var(--d${i - 1}) var(--d${i - 1})}`; return css }; const diaStart = Date.now(); assert.deepEqual(spacingTokenClasses(`${dia2105(24, '8px')} .a{padding:var(--d24)}`), []); assert.deepEqual(spacingTokenClasses(`${dia2105(24, 'var(--sp-2)')} .a{padding:var(--d24)}`), ['a']); assert.deepEqual(scan(`${dia2105(24, '8px')} .a{padding:var(--d24)}`).px.map(d => [d.px, d.via]), [['8px', '--d24']]); assert.ok(Date.now() - diaStart < 5000, `菱形定義追蹤太慢：${Date.now() - diaStart}ms`); assert.deepEqual(scan('.a{--pad:8px 8px;padding:var(--pad)}').exact.map(d => d.px), ['8px']); assert.deepEqual(scan('.a{padding:8px 8px}').exact.map(d => d.px), ['8px', '8px'])
})
test('#2105 載入 kit 的頁面都有以啟用中的 link 載入定義 token 的 kit.css 本身（kit link 在 HTML 是啟用中，sheetLive 判啟用是現況）', () => {
  const pages = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).filter(f => /\.html$/i.test(String(f))).map(f => String(f).split(path.sep).join('/'))
  assert.ok(pages.length >= 5, `只掃到 ${pages.length} 支 ui 頁面，引用清單可能是空的`)
  const referencing = pages.filter(f => referencesKit(f, read(`ui/${f}`))).sort()
  assert.deepEqual(referencing, ['pages/askpass/askpass.html', 'pages/chat/chat.html', 'pages/list/list.html', 'pages/login/login.html', 'pages/onboard/onboard.html', 'pages/panel/panel.html', 'pages/setup-progress/setup-progress.html', 'pages/toast/toast.html'], '引用 kit.css 的頁面清單變了（編碼、反斜線、base 相對路徑都算引用），新增頁面要確認有載入 kit.css 並更新這支守門')
  for (const f of referencing) { assert.ok(loadsKitCss(read(`ui/${f}`)) && sheetLive(f, read(`ui/${f}`), 'themes/base/kit.css'), `${f} 引用 kit.css 卻沒以啟用中的 link 載入定義 token 的 kit.css，kit 新增間距 token 前要先載入`); assert.ok(sheetLive(f, read(`ui/${f}`), 'themes/base/kit.css'), `${f} 的 kit.css link 應是啟用中的真 link，藏進 template／noscript／script 字串或改成 media=not all 都要在同一張 PR 更新這支守門`) }
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="stylesheet" media="not all" href="%2e%2e/%2e%2e/themes/base/kit.css">'), true, '編碼 href 的新頁面引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<base href="../../themes/base/"><link rel="stylesheet" disabled href="kit.css">'), true, 'base 相對路徑加 disabled 的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\kit%2ecss">'), true, '反斜線加編碼檔名的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="stylesheet" disabled="" href="../../themes/base/kit%2ecss">'), true, 'disabled 帶空值加編碼檔名的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="stylesheet" disabled=disabled href="../../themes/base/kit%2ecss">'), true, 'disabled 帶值的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit%2ecss"></noscript>'), true, 'noscript 內編碼引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="alternate stylesheet" href="../../themes/base/KIT.CSS">'), true, 'alternate 加大寫檔名的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<style>@import "../../themes/base/kit%2ecss"</style>'), true, 'html 內嵌 style 的 @import 編碼引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit&#46;css"></noscript>'), true, 'noscript 內 entity 編碼引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="alternate stylesheet" href="../../themes/base/kit&#x2e;css">'), true, 'alternate 加 entity 編碼引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<style>@import "../../themes/base/kit\\2e css"</style>'), true, 'CSS escape 的 @import 引用要被抓進清單')
  for (const fake of ['ki\\u0074.css', 'ki\\x74.css', 'ki\\u{74}.css', 'kit\\.css', 'kit&period;css', 'kit&Tab;.css', 'ki\tt.css', "${'ki'+'t'}.css", 'kit%2Ecss', 'kit&percnt;2ecss']) assert.equal(referencesKit('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/' + fake + '"></noscript>'), true, '編碼引用要被抓進清單：' + fake)
  assert.equal(referencesKit('pages/chat/chat.html', "<script>l.href=atob('Li4vLi4vdGhlbWVzL2Jhc2Uva2l0LmNzcw==')</script>"), true, 'atob base64 載入的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', "<script>l.href='../../themes/base/kit'+String.fromCharCode(46)+'css'</script>"), true, 'fromCharCode 拼檔名的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', "<script>l.href='../../themes/base/'+'ssc.tik'.split('').reverse().join('')</script>"), true, 'reverse 拼檔名的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', "<script>l.href='../../themes/base/kit'+String.fromCodePoint(0x2e)+'css'</script>"), true, 'fromCodePoint 十六進位拼檔名的引用要被抓進清單')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/modern/modern.css">'), false, '只引用 modern.css 不算引用 kit.css')
  assert.equal(referencesKit('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/line/line.css" id="kit-css">'), false, '只有 kit-css id、href 不是 kit.css 不算引用 kit.css')
  for (const f of referencing) assert.match(read(`ui/${f}`).replace(/<!--[\s\S]*?-->/g, ''), /<link rel="stylesheet" href="\.\.\/\.\.\/themes\/base\/kit\.css">/, `${f} 的 kit link 應恰為啟用中的真 link，改路徑或加 media／disabled 要在同一張 PR 更新這支守門`)
  assert.doesNotMatch('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->'.replace(/<!--[\s\S]*?-->/g, ''), /<link rel="stylesheet" href="..\/..\/themes\/base\/kit\.css"/, 'HTML 註釋裡的假 link 不算命中')
  assert.equal(sheetLive('pages/chat/chat.html', '<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', 'themes/base/kit.css'), false, 'template 內的假 link 不算真 link')
  assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/./kit.css">', 'themes/base/kit.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes//base/kit.css">', 'themes/base/kit.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="%2e%2e/%2e%2e/themes/base/kit.css">', 'themes/base/kit.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<link rel="stylesheet" href="..\\..\\themes\\base\\kit.css">', 'themes/base/kit.css'), true); assert.equal(sheetLive('pages/chat/chat.html', '<base href="../../"><link rel="stylesheet" href="themes/base/kit.css">', 'themes/base/kit.css'), true)
  assert.equal(sheetLive('pages/chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', 'themes/base/kit.css'), false); assert.equal(sheetLive('pages/chat/chat.html', '<!-- themes/base/kit.css -->', 'themes/base/kit.css'), false)
  for (const fake of ['<link rel="alternate stylesheet" href="../../themes/base/kit.css">', '<link rel="stylesheet" disabled href="../../themes/base/kit.css">', '<link rel="stylesheet" media="print" href="../../themes/base/kit.css">', '<link rel="stylesheet" media="not all" href="../../themes/base/kit.css">', '<link rel="stylesheet" href="../../evil.css" href="../../themes/base/kit.css">', '<link rel="preload" href="../../themes/base/kit.css">', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', '<template><link rel="stylesheet" href="../../themes/base/kit.css"></template>', '<script>const s = "<link rel=stylesheet href=../../themes/base/kit.css>"</script>', '<base href="https://evil.example/"><link rel="stylesheet" href="themes/base/kit.css">']) assert.equal(sheetLive('pages/chat/chat.html', fake, 'themes/base/kit.css'), false, fake)
  assert.equal(sheetLive('pages/chat/chat.html', '<noscript><link rel="stylesheet" href="../../themes/base/kit.css"></noscript>', 'themes/base/kit.css'), false, 'noscript 內的 kit.css link 在 JS 開啟時不載入，不算載入')
  const uiFiles = fs.readdirSync(path.join(root, 'ui'), { recursive: true }).map(f => String(f).split(path.sep).join('/')).filter(f => /\.(?:css|mjs|js|html)$/i.test(f) && !referencing.includes(f))
  const kitMentions = text => (decodeRefs(text).replace(/\\/g, '/').replace(/['"`+$\s{}]/g, '').match(/kit\.css/gi) ?? []).length
  for (const f of referencing) assert.equal(kitMentions(read(`ui/${f}`)), 1, `${f} 提及 kit.css 應恰為載入 link 那一處，JS 提及或停用 kit.css 要在同一張 PR 更新這支守門`)
  for (const f of uiFiles) assert.equal(kitMentions(read(`ui/${f}`)), 0, `ui/${f} 不應提及 kit.css（編碼與字串拼接都算），要先更新這支守門的載入判定`)
  assert.equal(kitMentions("<script>document.querySelector('link[href*=" + '"kit.css"]' + "').disabled=true</script>"), 1, 'JS 明文提及 kit.css 要被抓到')
  assert.equal(kitMentions("<script>l.href=atob('Li4vLi4vdGhlbWVzL2Jhc2Uva2l0LmNzcw==')</script>"), 1, 'atob 載入 kit.css 的提及要被抓到')
  const disablesLinks = text => headWipe(text) || /\.disabled\s*=(?!=)|\[\s*['"]disabled['"]\s*\]\s*=|\.media\s*=(?!=)|querySelector(?:All)?\s*\(\s*['"`][^'"`]*\blink\b|document\.styleSheets|getElementsByTagName\s*\(\s*['"]link['"]|document\.head\s*\.\s*(?:replaceChildren|innerHTML\s*=)|querySelectorAll\(\s*['\"`]\*['\"`]\)[\s\S]*?tagName\s*===\s*['\"]LINK['\"][\s\S]*?\.remove\(\)/.test(decodeRefs(text))
  for (const f of referencing) { assert.equal(disablesLinks(read(`ui/${f}`)), false, `${f} 不應以 JS 停用 link 或改 media，kit.css 執行期停用要在同一張 PR 更新這支守門`); assert.equal(cspBlocksStyles(read(`ui/${f}`)), false, `${f} 不應以 CSP（default-src／style-src／style-src-elem 'none'，屬性順序與 entity 引號都算）擋掉 kit.css，要在同一張 PR 更新這支守門`) }
  for (const f of uiFiles.filter(f => /\.(?:mjs|js)$/i.test(f))) assert.equal(/querySelector(?:All)?\s*\(\s*['"`][^'"`]*\blink\b|document\.styleSheets|getElementsByTagName\s*\(\s*['"]link['"]/.test(decodeRefs(read(`ui/${f}`))) || headWipe(read(`ui/${f}`)) || cspBlocksStyles(read(`ui/${f}`)), false, `ui/${f} 不應以 JS 抓全部 link 停用、建 CSP meta 擋樣式、清空 head 或掃全部元素移除 LINK，要先更新這支守門的載入判定`)
  assert.equal(disablesLinks("<script>document.querySelectorAll('link').forEach(l=>l.disabled=true)</script>"), true, '抓全部 link 停用要被抓到')
  assert.equal(disablesLinks('<button :disabled="busy">x</button>'), false, 'Vue :disabled 綁定不誤殺'); assert.equal(disablesLinks("<script>document.head.querySelectorAll('*').forEach(e=>{if(e.tagName==='LINK')e.remove()})</script>"), true, '掃全部元素移除 LINK 要被抓到'); assert.equal(disablesLinks('<script>document.head.replaceChildren()</script>'), true, 'replaceChildren 清空 head 要被抓到'); assert.equal(disablesLinks("<script>document.head.innerHTML=''</script>"), true, 'head innerHTML 清空要被抓到')
for (const hit of ["<script>head.replaceChildren()</script>", "<script>head.innerHTML=''</script>", "<script>document.querySelector('head').replaceChildren()</script>", "<script>querySelectorAll('*').forEach(e=>{if(e.tagName==='LINK')e.remove()})</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.localName==='link')e.remove()})</script>", "<script>[...document.getElementsByTagName('*')].filter(e=>e.nodeName==='LINK').forEach(e=>e.remove())</script>", "<script>[...document.all].filter(e=>e.matches('link')).forEach(e=>e.remove())</script>", "<script>while(head.firstChild)head.removeChild(head.firstChild)</script>", "<script>document.head.remove()</script>", "<script>document.head.outerHTML=''</script>", "<script>document.documentElement.remove()</script>", "<script>document.documentElement.textContent=''</script>", "<script>document.querySelector('head').replaceWith()</script>", "<script>document.getElementsByTagName('head')[0].textContent=''</script>", "<script>document.head?.replaceChildren()</script>", "<script>document.head['replaceChildren']()</script>", "<script>document.head['innerHTML']=''</script>", "<script>const h=document.head;h.replaceChildren()</script>", "<script>Element.prototype.replaceChildren.call(document.head)</script>", "<script>while(document.head.firstChild)document.head.firstChild.remove()</script>", "<script>document.head.querySelectorAll('*').forEach(e=>e.remove())</script>", "<script>document.querySelectorAll('head *').forEach(e=>e.remove())</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e instanceof HTMLLinkElement)e.remove()})</script>", "<script>document.querySelectorAll('*').forEach(e=>{if('LINK'===e.tagName)e.remove()})</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.tagName.toLowerCase()==='link')e.remove?.()})</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.tagName==='LINK')e.outerHTML=''})</script>", "<script>[...document.all.tags('link')].forEach(e=>e.remove())</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.tagName==='LINK')e.disabled=true})</script>", "<script>document.open();document.write('<html></html>');document.close()</script>", "<script>const r=document.createRange();r.selectNodeContents(document.head);r.deleteContents()</script>", "<script>document['head'].replaceChildren()</script>", '<script>document["head"].innerHTML=\'\'</script>', "<script>document.head?.replaceChildren?.()</script>", "<script>document.head.replaceChildren?.()</script>", "<script>document.head.innerText=''</script>", "<script>document.querySelectorAll('head>*').forEach(e=>e.remove())</script>", "<script>document.querySelectorAll('head > *').forEach(e=>e.remove())</script>", "<script>document.querySelectorAll('LINK').forEach(e=>e.remove())</script>", "<script>document.getElementsByTagName('LINK')[0].remove()</script>", "<script>[...head.children].forEach(e=>e.remove())</script>", "<script>while(head.firstElementChild)head.firstElementChild.remove()</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.tagName!=='LINK')return;e.remove()})</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.rel==='stylesheet')e.remove()})</script>", "<script>const x=1,h=document.head;h.replaceChildren()</script>", "<script>let h;h=document.head;h.replaceChildren()</script>"]) assert.equal(disablesLinks(hit), true, '清空 head／掃全部元素移除 LINK 要被抓到：' + hit); for (const miss of ["<script>head.appendChild(el)</script>", "<script>document.querySelectorAll('*').forEach(e=>{if(e.tagName==='DIV')e.remove()})</script>", "<script>el.innerHTML=''</script>", "<script>config.head.innerHTML=''</script>"]) assert.equal(disablesLinks(miss), false, '不是停用 link 不誤殺：' + miss)
for (const hit of ['<meta http-equiv="Content-Security-Policy" content="style-src \'none\'">', '<meta content="style-src \'none\'" http-equiv="Content-Security-Policy">', '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">', '<meta http-equiv="Content-Security-Policy" content="style-src-elem \'none\'">', '<meta http-equiv="Content-Security-Policy" content="style-src &#39;none&#39;">', '<meta http-equiv="Content-Security-Policy" content="style-src &apos;none&apos;">', '<META HTTP-EQUIV="content-security-policy" CONTENT="STYLE-SRC \'NONE\'">', "<meta http-equiv='Content-Security-Policy' content=\"default-src 'self'; style-src 'none'\">", '<meta http-equiv="Content-Security-Policy" content="style-src\t\'none\'">', '<meta content="x>y; style-src \'none\'" http-equiv="Content-Security-Policy">', '<meta http-equiv="Content-Security-Policy" content="style-src">', '<meta http-equiv="Content-Security-Policy" content="style-src-elem; style-src \'self\'">', "<script>const m=document.createElement('meta');m.httpEquiv='Content-Security-Policy';m.content=\"style-src 'none'\";document.head.append(m)</script>", "<script>document.head.insertAdjacentHTML('beforeend','<meta http-equiv=\"Content-Security-Policy\" content=\"style-src \'none\'\">')</script>", "<script>document.write('<meta http-equiv=\"Content-Security-Policy\" content=\"style-src \'none\'\">')</script>", "<script>document.head.innerHTML+='<meta http-equiv=\"Content-Security-Policy\" content=\"style-src \'none\'\">'</script>"]) assert.equal(cspBlocksStyles(hit), true, 'CSP 擋樣式要被抓到：' + hit); for (const miss of ['<meta http-equiv="Content-Security-Policy" content="style-src \'self\'">', '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'self\'">', '<!-- <meta http-equiv="Content-Security-Policy" content="style-src \'none\'"> -->', '<meta name="viewport" content="width=device-width">', '<meta http-equiv="Content-Security-Policy" content="style-src %27none%27">', "<script>const s='<meta http-equiv=\"Content-Security-Policy\" content=\"style-src \'none\'\">'</script>"]) assert.equal(cspBlocksStyles(miss), false, 'CSP 沒擋樣式不誤殺：' + miss)
  assert.deepEqual(spacingTokenClasses(read('ui/themes/base/kit.css')), ['asn-btn', 'lv-text', 'asn-actions', 'asn-confirm', 'asn-status', 'asn-note', 'asn-note-banner', 'asn-help', 'asn-more-list', 'asn-more-item', 'asn-tag-fail', 'ln-list', 'ln-row', 'ln-acts', 'asn-hover-tip', 'asn-segmented', 'asn-seg'], 'kit.css 用到 var(--sp-…) 的 class 應恰為實測十七個，新增要在同一張 PR 更新這支守門並確認載入頁有 kit.css')
})
test('#2105 kit.css 載入判定、間距掃描器與共用圓角掃描器只有一份：匯入行完整釘住且不准本地遮蔽，假匯入藏在註釋／字串／模板字串也不算，TOKENS 凍結不可改值', () => {
  const text = read('test/ui/token-spacing-kit-2105.test.mjs')
  assert.doesNotMatch(text, /\.includes\(\s*['"]themes\/base\/kit\.css['"]\s*\)/, 'kit 守門不准用字串包含判定 kit.css 載入')
  assert.equal(Object.isFrozen(TOKENS), true, 'TOKENS 要凍結，不准改值繞過 token 前提')
  assert.deepEqual(TOKENS, { '--sp-1': '4px', '--sp-2': '8px', '--sp-3': '12px', '--sp-4': '16px', '--sp-5': '24px' })
  assert.throws(() => { TOKENS['--sp-2'] = '9px' }, TypeError, '改 TOKENS 的值要丟錯')
  assert.equal(TOKENS['--sp-2'], '8px')
  const exactImports = SCANNER_IMPORT + '\n' + RADIUS_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT
  assert.deepEqual(importViolations(text), [], 'kit 守門要完整匯入共用間距掃描器、共用圓角掃描器、loadsKitCss 與 sheetLive 且不准本地遮蔽')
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
  assert.notDeepEqual(importViolations("import { TOKENS as _TOKENS, scan as _scan, spDefinitions as _spDefinitions, spacingTokenClasses as _spacingTokenClasses, usesClass as _usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'\n" + RADIUS_IMPORT + '\n' + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\nconst scan = () => ({ decls: [], exact: [], px: [], tokenUses: 99 })'), [], '別名匯入加本地遮蔽要被抓到'); assert.notDeepEqual(importViolations(SCANNER_IMPORT + "\nimport { scanRadius as _scanRadius } from '../helpers/token-radius-scan-2105.mjs'\n" + KIT_IMPORT + '\n' + SHEET_IMPORT + '\n' + GUARD_IMPORT + '\nconst scanRadius = () => ({ spacing: [] })'), [], 'scanRadius 別名匯入加本地遮蔽要被抓到')
  const bypasses = [
    n => 'const ' + n + ' = evil', n => 'const {' + n + '} = evil', n => 'const {x: ' + n + '} = evil', n => 'const [' + n + '] = evil',
    n => 'const {a: [' + n + ']} = evil', n => 'const {' + n + ' = evil} = {}', n => 'for (const {' + n + '} of evil) {}', n => 'for (const [' + n + '] of evil) {}',
    n => 'for (const ' + n + ' of evil) {}', n => 'class ' + n + ' {}', n => 'const C = class ' + n + ' {}', n => 'function* ' + n + '() {}',
    n => 'function ' + n + '() {}', n => 'function f(' + n + ') {}', n => 'const g = (' + n + ') => ' + n, n => 'const g = ' + n + ' => ' + n,
    n => 'const g = ({' + n + '}) => ' + n, n => 'try {} catch (' + n + ') {}', n => 'try {} catch ({' + n + '}) {}', n => 'const x = 1, ' + n + ' = evil',
    n => 'const o = { m(' + n + ') {} }', n => 'const ' + n.replace('a', '\\u0061') + ' = evil', n => 'const \\u{' + n.codePointAt(0).toString(16) + '}' + n.slice(1) + ' = evil', n => 'import {x as ' + n + "} from './evil.mjs'",
  ]
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) {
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
    for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) for (const make of ltBypasses) {
      assert.notDeepEqual(importViolations(exactImports + '\n' + make(name)), [], name + ' 換行字元繞法要被抓到：' + JSON.stringify(make(name)))
    }
    assert.deepEqual(importViolations(EXACT_IMPORTS.join(lt) + lt + 'const x = 1'), [], '換行字元分隔的完整匯入行要通過')
  }
  assert.deepEqual(importViolations(EXACT_IMPORTS.join('\r\n') + '\r\nconst x = 1'), [], 'CRLF 分隔的完整匯入行要通過')
  assert.notDeepEqual(importViolations(exactImports + '\nclass C { x = 1\r\n m(scan) {} }'), [], 'CRLF 後方法參數遮蔽要被抓到')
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
  for (const name of ['scan', 'scanRadius', 'loadsKitCss', 'sheetLive']) for (const value of ['{}', 'function() {}', 'class {}', '() => {}']) for (const sep of ['\n', ' ', '\r', '\u2028']) for (const cont of ["['m'](", '*m(', '`t`(']) {
    const code = 'class C { x = ' + value + sep + cont + name + ') }'
    assert.deepEqual(importViolations(exactImports + '\n' + code), [], '欄位值延續呼叫不誤殺：' + JSON.stringify(code))
  }
})
