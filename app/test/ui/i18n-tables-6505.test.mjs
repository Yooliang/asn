import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const DIR = fileURLToPath(new URL('../../../shared/i18n/', import.meta.url))
const FILES = ['en.json', 'zh-Hant.json']
const read = f => fs.readFileSync(DIR + f, 'utf8').replace(/\r\n/g, '\n')

const KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const PLURAL = /_(one|other)$/
const PARAM = /\{([A-Za-z]\w*)\}/g
const CHINESE = /[\p{Script=Han}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/u

const formsOf = table => Object.keys(table).reduce((m, k) => {
  const base = k.replace(PLURAL, '')
  return m.set(base, [...(m.get(base) ?? []), PLURAL.exec(k)?.[1] ?? 'plain'].sort())
}, new Map())
const paramsOf = text => [...new Set([...text.matchAll(PARAM)].map(m => m[1]))].sort().join('、')

export function tableErrors(zh, en) {
  const errs = []
  for (const [lang, table] of [['zh-Hant', zh], ['en', en]]) {
    for (const [key, text] of Object.entries(table)) {
      if (!KEY.test(key)) errs.push(`${lang} ${key}：鍵要寫成「領域.名稱」，只用小寫英數與底線`)
      if (typeof text !== 'string' || !text.trim()) { errs.push(`${lang} ${key}：空字串`); continue }
      if (/[{}]/.test(text.replace(PARAM, ''))) errs.push(`${lang} ${key}：大括號只能用來寫參數，照 {name} 的寫法`)
      if (lang === 'en' && CHINESE.test(text)) errs.push(`en ${key}：英文那份有中文或全形標點`)
    }
  }
  const zhForms = formsOf(zh), enForms = formsOf(en)
  for (const base of new Set([...zhForms.keys(), ...enForms.keys()])) {
    const z = zhForms.get(base), e = enForms.get(base)
    if (!z || !e) { errs.push(`${base}：${z ? 'en' : 'zh-Hant'} 少了這個鍵`); continue }
    const plural = [...z, ...e].some(f => f !== 'plain')
    if (plural && (z.join() !== 'other' || e.join() !== 'one,other')) errs.push(`${base}：單複數不齊，zh-Hant 只有 _other，en 要有 _one 與 _other，不能另外有不帶字尾的`)
    const texts = [zh, en].flatMap(t => ['', '_one', '_other'].map(s => t[base + s])).filter(t => typeof t === 'string')
    const params = [...new Set(texts.map(paramsOf))]
    if (params.length > 1) errs.push(`${base}：參數不同（${params.map(p => p || '沒有參數').join('／')}）`)
    if (plural && texts.some(t => !t.includes('{count}'))) errs.push(`${base}：單複數的句子要用 {count} 放數量`)
  }
  const bySentence = new Map()
  for (const base of zhForms.keys()) {
    if (!enForms.has(base)) continue
    const sentence = [zh, en].map(table => ['', '_one', '_other'].map(s => table[base + s] ?? null))
    if (sentence.flat().some(text => text !== null && typeof text !== 'string')) continue
    const key = JSON.stringify(sentence)
    bySentence.set(key, [...(bySentence.get(key) ?? []), base])
  }
  for (const bases of bySentence.values()) {
    if (bases.length > 1) errs.push(`${bases.sort().join('、')}：繁中與英文都相同，合成一個鍵`)
  }
  return errs
}

const zh = { 'accounts.count_other': '{count} 個帳號', 'chat.no_such_message': '群組裡還沒有第 {n} 則。', 'common.cancel': '取消' }
const en = { 'accounts.count_one': '{count} account', 'accounts.count_other': '{count} accounts', 'chat.no_such_message': "Message {n} isn't in this group yet.", 'common.cancel': 'Cancel' }
const without = (table, key) => Object.fromEntries(Object.entries(table).filter(([k]) => k !== key))
const caught = (z, e, word) => assert.ok(tableErrors(z, e).some(x => x.includes(word)), `要抓得到「${word}」，實際：${tableErrors(z, e).join('；') || '沒有錯'}`)

test('#6505 字串表正本只有 shared/i18n 底下這兩個檔', () => {
  assert.deepEqual(fs.readdirSync(DIR).sort(), FILES)
})

test('#6505 兩份正本的鍵、參數、單複數對得上，英文沒有中文，沒有空字串', () => {
  const [realEn, realZh] = FILES.map(f => JSON.parse(read(f)))
  assert.ok(Object.keys(realZh).length >= 3 && Object.keys(realEn).length >= 4, '字串表讀起來是空的')
  assert.deepEqual(tableErrors(realZh, realEn), [])
})

test('#6505 正本一鍵一行、照鍵排序、鍵不重複，多人同時加鍵時才好合併', () => {
  for (const f of FILES) {
    const sorted = Object.fromEntries(Object.entries(JSON.parse(read(f))).sort(([a], [b]) => (a < b ? -1 : 1)))
    assert.equal(read(f), JSON.stringify(sorted, null, 2) + '\n', `shared/i18n/${f} 的順序、格式不對，或同一個鍵寫了兩次`)
  }
})

test('#6505 對得上的兩份表不報錯', () => {
  assert.deepEqual(tableErrors(zh, en), [])
})

test('#6505 守門抓得到：少鍵、參數不同、英文夾中文、空字串', () => {
  caught(zh, without(en, 'common.cancel'), 'en 少了這個鍵')
  caught(without(zh, 'common.cancel'), en, 'zh-Hant 少了這個鍵')
  caught(zh, { ...en, 'chat.no_such_message': 'Message {seq} is missing.' }, '參數不同')
  caught(zh, { ...en, 'chat.no_such_message': 'This message is missing.' }, '參數不同')
  for (const text of ['取消', 'Cancel 取消', 'Cancel，then close', 'Cancel（now）']) caught(zh, { ...en, 'common.cancel': text }, '有中文')
  for (const text of ['', '  ']) {
    caught(zh, { ...en, 'common.cancel': text }, 'en common.cancel：空字串')
    caught({ ...zh, 'common.cancel': text }, en, 'zh-Hant common.cancel：空字串')
  }
})

test('#6505 守門抓得到：單複數不齊、參數或鍵的寫法不對', () => {
  caught(zh, without(en, 'accounts.count_one'), '單複數不齊')
  caught(zh, without(en, 'accounts.count_other'), '單複數不齊')
  caught({ ...zh, 'accounts.count_one': '{count} 個帳號' }, en, '單複數不齊')
  caught({ ...without(zh, 'accounts.count_other'), 'accounts.count': '{count} 個帳號' }, en, '單複數不齊')
  caught(zh, { ...en, 'accounts.count_one': 'One account' }, '參數不同')
  caught({ ...zh, 'accounts.count_other': '{n} 個帳號' }, { ...en, 'accounts.count_one': '{n} account', 'accounts.count_other': '{n} accounts' }, '{count}')
  for (const text of ['Cancel {', 'Cancel { name }', 'Cancel {名字}', 'Cancel ${name}}']) caught(zh, { ...en, 'common.cancel': text }, '大括號')
  for (const key of ['cancel', 'Common.cancel', 'common.取消', 'common.cancel-now']) caught({ ...zh, [key]: '取消' }, { ...en, [key]: 'Cancel' }, '領域.名稱')
})

test('#6552 繁中與英文都相同的兩個鍵要合成一個，中文同字英文不同不擋', () => {
  caught({ ...zh, 'common.dismiss': '取消' }, { ...en, 'common.dismiss': 'Cancel' }, 'common.cancel、common.dismiss：繁中與英文都相同，合成一個鍵')
  assert.deepEqual(tableErrors({ ...zh, 'common.open': '開啟', 'device.turn_on': '開啟' }, { ...en, 'common.open': 'Open', 'device.turn_on': 'Turn on' }), [])
  assert.deepEqual(tableErrors({ ...zh, 'common.dismiss': '取消' }, { ...en, 'common.dismiss': 'Dismiss' }), [])
})

test('#6552 單複數視為同一個鍵，整組相同才算重複', () => {
  caught({ ...zh, 'members.count_other': '{count} 個帳號' }, { ...en, 'members.count_one': '{count} account', 'members.count_other': '{count} accounts' }, 'accounts.count、members.count：繁中與英文都相同，合成一個鍵')
  assert.deepEqual(tableErrors(zh, { ...en, 'accounts.count_one': '{count} accounts' }), [])
  assert.deepEqual(tableErrors({ ...zh, 'accounts.total': '{count} 個帳號' }, { ...en, 'accounts.total': '{count} accounts' }), [])
})

test('#6505 英文常用的符號不誤抓成中文', () => {
  for (const text of ['Sending…', 'Couldn’t load “this”', 'Running · View only', 'A – B — C']) assert.deepEqual(tableErrors(zh, { ...en, 'common.cancel': text }), [])
})
