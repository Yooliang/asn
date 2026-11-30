// 手機底部浮層的返回鍵登記守門（#1763 D1）：系統返回鍵一定要能關掉底部浮層。
// 兩種浮層各自的「有登記」是：
//   ① 用共用外殼 AsnDialog layout="stack" 的檔：要匯出 SHEET_NAME，而且 m.js 要用同一個名字 bindSheetBack（lib/sheet-back.mjs）。
//   ② m.html 裡手寫的 div.m-ops：外殼的條件是 nav.sheet === '名字'（開的時候用 go() 推了一筆記錄，返回鍵由導覽退掉）算有登記；
//      條件不是 nav.sheet 的，要列在 test/golden/sheet-back-exempt.json 的豁免清單裡。豁免清單只准減少（現在是確認指紋那 3 個，C7b-2b 合併後歸零）。
// 新增一個浮層又沒登記就紅；豁免的浮層已經改好了（清單裡的條件在 m.html 找不到）也紅，要從清單刪掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ui = path.join(root, 'ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const walk = d => fs.readdirSync(path.join(ui, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === 'vendor' ? [] : walk(d + '/' + e.name)) : [d + '/' + e.name])
const GOLDEN = path.join(root, 'test', 'golden', 'sheet-back-exempt.json')

/** 用 stack 外殼的檔：內容裡有 <asn-dialog ... layout="stack"（共用外殼自己不算） */
export const stackUsers = files => files.filter(f => f !== 'lib/dialog.mjs' && /<asn-dialog\b[^>]*\blayout="stack"/.test(read(f)))
export const sheetNameOf = text => text.match(/export const SHEET_NAME = '([^']+)'/)?.[1] ?? ''
/** m.js 有沒有「用這個檔匯出的 SHEET_NAME」呼叫 bindSheetBack */
export function registered(mjs, rel) {
  const imp = mjs.match(new RegExp(`import \\{([^}]*)\\} from '\\./${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`))
  const alias = imp?.[1].match(/\bSHEET_NAME as (\w+)/)?.[1]
  if (!alias) return false
  return new RegExp(`bindSheetBack\\(\\{[^}]*\\bname: ${alias}\\b`).test(mjs)
}
/** m.html 裡每個手寫 div.m-ops 的條件，分成「看 nav.sheet 的」與「不看的」 */
export function rawOverlays(html) {
  return [...html.matchAll(/<div class="m-ops"[^>]*?\bv-if="([^"]*)"/g)].map(m => m[1]).map(cond => ({ cond, nav: /\bnav\.sheet === '\w+'/.test(cond) }))
}

test('#1763 D1 每個用 stack 外殼的檔都有登記返回鍵：匯出 SHEET_NAME、m.js 用同一個名字 bindSheetBack', () => {
  const files = [...walk('lib'), ...walk('parts'), 'm.html', 'list.html'].filter(f => /\.(mjs|html)$/.test(f))
  const users = stackUsers(files)
  assert.ok(users.length >= 1, '至少重新登入抽屜用了 stack 外殼，掃不到代表掃描壞了')
  const mjs = read('m.js'), names = []
  for (const f of users) {
    const n = sheetNameOf(read(f))
    assert.ok(n, `${f} 用了 AsnDialog layout="stack"，但沒有 export const SHEET_NAME = '名字'（返回鍵登記，見 lib/sheet-back.mjs）`)
    assert.ok(registered(mjs, f), `${f} 的 SHEET_NAME 沒有在 m.js 用 bindSheetBack({ name: ... }) 登記，手機返回鍵關不掉這個浮層`)
    names.push(n)
  }
  assert.equal(new Set(names).size, names.length, `浮層名字不能重複：${names}`)
})

test('#1763 D1 m.html 手寫的 div.m-ops：看 nav.sheet 的算登記；其餘必須在豁免清單，且豁免清單只准減少', () => {
  const ex = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')).exempt
  const found = rawOverlays(read('m.html'))
  assert.ok(found.length >= 8, '掃不到 m.html 的抽屜，掃描壞了')
  const loose = found.filter(o => !o.nav).map(o => o.cond)
  const unregistered = loose.filter(c => !ex.includes(c))
  assert.deepEqual(unregistered, [], '這些手寫抽屜沒登記返回鍵（沒看 nav.sheet、也不在豁免清單）：新浮層請用 AsnDialog layout="stack" + bindSheetBack')
  const stale = ex.filter(c => !loose.includes(c))
  assert.deepEqual(stale, [], '豁免清單裡這些浮層已經改好或不見了，請從 test/golden/sheet-back-exempt.json 刪掉（清單只准減少）')
})

test('#1763 D1 登記偵測是真的：沒匯出名字、m.js 沒接、名字對不上都抓得到', () => {
  const mjs = `import { AsnReloginDrawer, SHEET_NAME as RL } from './parts/relogin-drawer.mjs'\nconst b = bindSheetBack({ watch, nav, name: RL, isOpen })`
  assert.equal(registered(mjs, 'parts/relogin-drawer.mjs'), true)
  assert.equal(registered(mjs.replace('name: RL', 'name: \'x\''), 'parts/relogin-drawer.mjs'), false, 'name 不是匯入的 SHEET_NAME')
  assert.equal(registered(mjs.replace('bindSheetBack', 'other'), 'parts/relogin-drawer.mjs'), false)
  assert.equal(registered(mjs, 'parts/other.mjs'), false)
  assert.equal(sheetNameOf(`export const SHEET_NAME = 'relogin'`), 'relogin')
  assert.equal(sheetNameOf('const SHEET_NAME = 1'), '')
  assert.deepEqual(rawOverlays(`<div class="m-ops" v-if="nav.sheet === 'a' && b" @click.self="x"><div class="m-ops" v-if="vp.sheet">`), [{ cond: "nav.sheet === 'a' && b", nav: true }, { cond: 'vp.sheet', nav: false }])
})
