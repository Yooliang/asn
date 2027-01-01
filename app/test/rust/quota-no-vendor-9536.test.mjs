import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const QUOTA = new URL('../../src-tauri/src/quota/', import.meta.url)
const VENDORS = new URL('../../../shared/vendors/', import.meta.url)
const SHARED = /^quota_(readers|core)(\.rs$|\/)/
const PROGRAM_NAMES = ['agy']
const LEFT = {
  'quota_readers.rs': ['agy', 'claude', 'gemini', 'minimax', '網址'],
  'quota_readers/agy.rs': ['agy', 'gemini'],
  'quota_readers/creds.rs': ['minimax'],
  'quota_readers/parse.rs': ['agy', 'gemini', 'minimax'],
  'quota_readers/readers.rs': ['agy', 'minimax'],
  'quota_readers/run.rs': ['agy', 'claude', 'gemini', 'minimax'],
  'quota_readers/settings.rs': ['agy', 'claude', 'minimax'],
  'quota_readers/store.rs': ['agy', 'claude', 'gemini', 'grok', 'minimax'],
}

const names = [...fs.readdirSync(VENDORS).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(new URL(f, VENDORS), 'utf8')).id).filter(id => id && id !== 'pi'), ...PROGRAM_NAMES].sort()
const found = text => {
  const code = rustProd(text.replace(/\r\n/g, '\n'))
  return [...names.filter(n => new RegExp(n, 'i').test(code)), ...(/https?:\/\//.test(code) ? ['網址'] : [])]
}
const files = fs.readdirSync(QUOTA, { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => SHARED.test(f) && f.endsWith('.rs') && !isRustTestFile(f.split('/').at(-1)))

test('共用的額度程式不認得任何一家，也不寫網址；還沒搬的列在清單，搬完要刪掉', () => {
  assert.ok(files.length > 5 && names.length > 6, `${files.length} 個檔、${names.length} 家`)
  assert.deepEqual(Object.fromEntries(files.map(f => [f, found(fs.readFileSync(new URL(f, QUOTA), 'utf8'))]).filter(([, got]) => got.length)), LEFT)
})

test('寫了廠牌名稱或網址就抓得到，註釋不算', () => {
  assert.deepEqual(found('const A: &str = "grok";'), ['grok'])
  assert.deepEqual(found('fn read_minimax() {}'), ['minimax'])
  assert.deepEqual(found('const URL: &str = "https://api.example.test";'), ['網址'])
  assert.deepEqual(found('// Grok 的額度\nfn read() {}'), [])
})
