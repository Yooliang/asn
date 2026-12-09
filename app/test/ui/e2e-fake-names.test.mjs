// 端到端測試（e2e.test.mjs）要先編譯出成品才跑：本機沒有成品就略過，PR 層的 CI 也不跑（#2834 整套放主線層，只有 push main 的 build 會跑）。
// 所以冒煙假資料（smoke/shots/shot.mjs）改了夥伴名字、它寫死的收件夥伴名漏改，要到併進主線才紅（#3176 → 主線 47f9c8df 的建置失敗）。
// 這支不需要成品，PR 層的 node-test 就會跑：e2e 寫死的收件夥伴名，必須是冒煙假資料裡真有的夥伴名字。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const namesIn = (text, re) => [...text.matchAll(re)].map(m => m[1])
/** e2e 文字裡寫死的收件夥伴名（to_agent），哪些不在冒煙假資料文字裡 */
export const unknownRecipients = (e2eText, shotText) => {
  const known = new Set(namesIn(shotText, /\b(?:name|from_agent|to_agent): '([^']+)'/g))
  return [...new Set(namesIn(e2eText, /\bto_agent: '([^']+)'/g))].filter(n => !known.has(n))
}

test('端到端測試寫死的收件夥伴名，冒煙假資料裡都有', () => {
  const e2e = read('./e2e.test.mjs')
  assert.ok(namesIn(e2e, /\bto_agent: '([^']+)'/g).length >= 2, '抓得到 e2e 寫死的收件夥伴名（抓不到就是這支守門失效了）')
  assert.deepEqual(unknownRecipients(e2e, read('../smoke/shots/shot.mjs')), [])
})

test('守門的抓法：假資料改了名字、e2e 還寫舊名，抓得到；名字對得上就放過', () => {
  const shot = "{ name: 'W-網站', status: 'idle' }, relay.mail(1, { from_node: 'W', from_agent: 'W-網站', to_agent: 'H-ASN' })"
  assert.deepEqual(unknownRecipients("{ to_node: 'W', to_agent: 'W-政策', body: 'x' }", shot), ['W-政策'])
  assert.deepEqual(unknownRecipients("{ to_node: 'W', to_agent: 'W-網站', body: 'x' }", shot), [])
  assert.deepEqual(unknownRecipients("{ to_agent: 'W-政策' }, { to_agent: 'W-政策' }", shot), ['W-政策'], '同一個舊名只報一次')
})
