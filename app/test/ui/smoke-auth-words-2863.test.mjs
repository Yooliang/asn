import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DRAWER_TEXT, HEALTHY_TEXT, buttonsOf } from '../../ui/lib/account/relogin-drawer.mjs'
import { LOGIN_LOST_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { reloginProbeSource } from '../smoke/probes/relogin.mjs'
import { reloginrowProbeSource } from '../smoke/probes/reloginrow.mjs'
import { dreloginProbeSource } from '../smoke/probes/drelogin.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')
const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(mjs|js|html)$/.test(e.name) ? [path.join(d, e.name)] : []))
const uiText = walk('ui').map(read).join('\n')
const drawerWords = Object.values(DRAWER_TEXT).map(v => (typeof v === 'function' ? v('辦公室') : v)).join('\n')
const shown = `${uiText}\n${drawerWords}\n${HEALTHY_TEXT}`
const barWords = new Set(['ok', 'fail', 'signing', 'open'].flatMap(step => buttonsOf({ step, canBack: true }).map(b => b.text)))

const probeLiterals = src => [...src.matchAll(/!\s*[\w.()]+\.includes\('([^']+)'\)/g)].map(m => m[1])
const probeFile = name => read(`test/smoke/probes/${name}.mjs`)

test('_2863_手機探測找授權鈕用的字_跟畫面上的字一致', () => {
  const src = reloginProbeSource('base')
  assert.ok(src.includes(`trim() !== '${LOGIN_LOST_TEXT.authButton}'`), '手機帳號頁的黃色鈕要找「' + LOGIN_LOST_TEXT.authButton + '」')
  assert.equal(LOGIN_LOST_TEXT.authButton, ENTRY_TEXT.rowButton)
  assert.ok(!src.includes(`trim() !== '${LOGIN_LOST_TEXT.button}'`), '手機探測不能再用舊字「' + LOGIN_LOST_TEXT.button + '」找鈕')
  assert.ok(src.includes('帳號頁卻沒有「' + LOGIN_LOST_TEXT.authButton + '」鈕'))
  const row = reloginrowProbeSource({ reloginrow: 'mobile' })
  assert.ok(row.includes(`mobile ? '${LOGIN_LOST_TEXT.authButton}' : '${LOGIN_LOST_TEXT.button}'`), '共用探測：手機要「重新授權」、電腦要「重新登入」')
  const desk = dreloginProbeSource('remote')
  assert.ok(desk.includes(`trim() !== '${LOGIN_LOST_TEXT.button}'`), '電腦版沒有改字，仍是「' + LOGIN_LOST_TEXT.button + '」')
})

test('_2863_手機探測檢查抽屜用的每一句字_都找得到出處', () => {
  const lits = new Set([...probeLiterals(probeFile('relogin')), '辦公室 授權 Claude'])
  assert.ok(lits.size >= 10, `抓到的字太少：${lits.size}`)
  const missing = [...lits].filter(t => !shown.includes(t) && !probeFile('relogin').split('\n').some(l => /^(export )?const (NOT_INSTALLED|LOGIN_OK|REQUEST) /.test(l) && l.includes(t)))
  assert.deepEqual(missing, [], '探測要找的字畫面上已經沒有：' + missing.join('｜'))
  assert.ok(drawerWords.includes('辦公室 授權 Claude'))
  const bars = [...probeFile('relogin').matchAll(/bottom\(\) !== '([^']+)'/g)].flatMap(m => m[1].replace(/[()]/g, '').split(' '))
  const stale = bars.filter(w => !barWords.has(w) && !['先關掉', '取消', '上一步', '下一步', '完成', '重來'].includes(w))
  assert.deepEqual(stale, [])
  assert.ok(bars.every(w => Object.values(DRAWER_TEXT).includes(w)), '底部按鈕的字要是抽屜的字')
})
