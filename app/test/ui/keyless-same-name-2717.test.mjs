import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLocalNotices, pruneDismissed, runLocalConfirm } from '../../ui/lib/notice/notice-local.mjs'
import { createKeylessWatch } from '../../ui/lib/partner/keyless-watch.mjs'

const INTERNAL = /agents\.json|設定檔|worker_id|編號鍵/

test('_2717_和現有夥伴同名的列出名字_說沒有補與要先改名_不給補的按鈕', () => {
  const [row] = buildLocalNotices({ keyless: { removable: [], config: [], sameName: ['甲'] } })
  assert.ok(row, '同名的那位也要出現在通知裡')
  assert.ok(row.text.includes('甲'))
  assert.match(row.text, /和現有的夥伴同名/)
  assert.match(row.text, /請先把現有的同名夥伴改名/)
  assert.doesNotMatch(row.text, INTERNAL)
  assert.equal(row.title, '這台電腦上有 1 位內建通道夥伴現在不會出現在名單上')
  assert.deepEqual(row.actions.map(a => a.id), [], '沒有可以補的就沒有補的按鈕')
})

test('_2717_同名的與可以補的同時有_兩句都在_補的按鈕還在', () => {
  const [row] = buildLocalNotices({ keyless: { removable: [], config: ['乙'], sameName: ['甲', '丙'] } })
  assert.ok(row.text.includes('乙') && row.text.includes('甲、丙這 2 位'))
  assert.match(row.text, /還有甲、丙這 2 位和現有的夥伴同名，ASN 不會替它們補設定/)
  assert.deepEqual(row.actions.map(a => a.id), ['fill'])
  assert.equal(row.title, '這台電腦上有 3 位內建通道夥伴現在不會出現在名單上')
})

test('_2717_只剩同名的那位時_關掉的記錄不清', () => {
  const out = pruneDismissed({ keyless: '甲', unnumbered: '' }, { keyless: { removable: [], config: [], sameName: ['甲'] } })
  assert.equal(out.keyless, '甲')
})

test('_2717_橋回的同名清單進到狀態_補完的結果句寫出有幾位因同名沒補', async () => {
  let fillCalls = 0
  const statusOf = () => ({ keyless_checked: true, keyless: { removable: [], config: fillCalls ? [] : ['乙'], same_name: ['甲'] } })
  const w = createKeylessWatch({ status: async () => statusOf(), remove: async () => statusOf(), fill: async () => { fillCalls++; return 1 }, roster: () => (fillCalls ? ['乙'] : []), delay: async () => {} })
  await w.refresh()
  assert.deepEqual(w.st.sameName, ['甲'])
  const shown = []
  await runLocalConfirm({ id: 'fill' }, { watch: w, keyless: w.st, show: (kind, text) => shown.push([kind, text]) })
  assert.deepEqual(shown, [['fail', '已補好 1 位，它回到名單了。有 1 位因為和現有夥伴同名，沒有補，請先改名。']])
})

test('_2717_舊版橋沒有同名清單_當成沒有', async () => {
  const w = createKeylessWatch({ status: async () => ({ keyless_checked: true, keyless: { removable: [], config: ['乙'] } }), remove: async () => ({}), delay: async () => {} })
  await w.refresh()
  assert.deepEqual(w.st.sameName, [])
})

test('_2717_橋回的同名清單是 null_當成沒有', async () => {
  const w = createKeylessWatch({ status: async () => ({ keyless_checked: true, keyless: { removable: [], config: ['乙'], same_name: null } }), remove: async () => ({}), delay: async () => {} })
  await w.refresh()
  assert.deepEqual(w.st.sameName, [])
  const [row] = buildLocalNotices({ keyless: w.st })
  assert.doesNotMatch(row.text, /同名/)
})

test('_2717_同名清單裡名字重複_只列一次_人數也只算一位', () => {
  const [row] = buildLocalNotices({ keyless: { removable: [], config: [], sameName: ['甲', '甲'] } })
  assert.equal(row.text.split('甲').length - 1, 1)
  assert.doesNotMatch(row.text, /這 2 位/)
  assert.equal(row.title, '這台電腦上有 1 位內建通道夥伴現在不會出現在名單上')
})
