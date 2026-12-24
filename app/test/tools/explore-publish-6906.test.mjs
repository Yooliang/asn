import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildContent, changeText, changes, draftProblems, dropFromLive, run } from '../../../supabase/tools/explore_content.mjs'
import { readExplore } from '../../ui/lib/explore/explore-content.mjs'

const seen = { checked_by: '小良', checked_on: '2026-12-25' }
const base = { url: 'https://example.com/a', lang: 'zh-Hant', start: '2026-12-25' }
const draft = () => ({
  version: 1, news_categories: [{ key: 'ai', label: 'AI 工具' }], product_categories: [{ key: 'sweet', label: '甜點' }],
  news: [{ ...base, ...seen, note: '原文第三段', key: 'news-1', title: '新工具', summary: '一句話', source: '官網', source_lang: 'en', source_date: '', category: 'ai' }],
  products: [{ ...base, ...seen, key: 'cake-1', title: '蛋糕', shop: '甜點店', price: 100, currency: 'TWD', affiliate: true, category: 'sweet', image: '/explore/img/cake-1.webp' }],
  ads: [{ ...base, ...seen, key: 'ad-1', title: '開幕', shop: '甜點店', sub: '第二件半價', cta: '去看看' }],
})
const live = { version: 1, rev: 1, published_at: '1970-01-01T00:00:00Z', news_categories: [], product_categories: [], news: [], products: [], ads: [] }
const now = new Date('2026-12-25T02:00:00Z')
const build = (d, l = live) => buildContent(d, { live: l, now })

test('#6906 草稿轉成內容檔：版本接著線上那一份，誰看過和備註不會出現在裡面，App 讀得到', () => {
  const { doc, problems } = build(draft())
  assert.deepEqual(problems, [])
  assert.deepEqual([doc.rev, doc.published_at], [2, '2026-12-25T02:00:00.000Z'])
  assert.doesNotMatch(JSON.stringify(doc), /checked_|note|小良|原文第三段/)
  const r = readExplore(JSON.stringify(doc), { now: now.getTime() })
  assert.deepEqual([r.ok, r.ad.key, r.news.map(x => x.key), r.products.map(x => x.key), r.dropped], [true, 'ad-1', ['news-1'], ['cake-1'], []])
})

test('#6906 擋下來的：沒人看過、日期不對、多了欄位、消息跟商品用同一個編號、檔頭多東西、格式不對', () => {
  const cases = [
    [d => delete d.news[0].checked_by, /消息第 1 筆（news-1）：還沒有人看過/],
    [d => { d.products[0].checked_on = '昨天' }, /商品第 1 筆（cake-1）：checked_on/],
    [d => { d.products[0].commission = 0.1 }, /多了 commission/],
    [d => { d.products[0].key = 'news-1' }, /key 跟消息的重複/],
    [d => { d.secret = 1 }, /檔頭多了 secret/],
    [d => delete d.products[0].affiliate, /affiliate/],
    [d => { d.ads[0].sample = true }, /範例/],
    [d => { d.news[0].url = 'http://example.com' }, /https/],
    [d => { d.news[0].category = 'x' }, /不在清單裡/],
  ]
  for (const [change, want] of cases) {
    const d = draft(); change(d)
    const out = build(d).problems
    assert.match(out.join('\n'), want)
  }
  const few = draft(); delete few.ads
  assert.deepEqual([build(few).problems, build(few).doc.ads], [[], []], '沒寫的清單就是空的')
  assert.deepEqual(draftProblems(null), ['草稿要是一份物件'])
  assert.match(build(draft(), {}).problems.join(), /線上那一份不對/)
  const big = draft(); big.news = Array.from({ length: 300 }, (_, i) => ({ ...big.news[0], key: `n-${i}`, summary: '字'.repeat(160), points: Array(5).fill('字'.repeat(160)) }))
  assert.match(build(big).problems.join('\n'), /整份超過 256 KB/)
})

test('#6906 下架：線上那一份拿掉那幾筆、版本加一，其餘不動；線上沒有的編號會說；內容有別的問題也不擋下架', () => {
  const on = build(draft()).doc
  const { doc, problems } = dropFromLive(on, ['cake-1'], { now })
  assert.deepEqual([problems, doc.rev, doc.products, doc.news, doc.ads], [[], 3, [], on.news, on.ads])
  assert.deepEqual(dropFromLive(on, ['nope']).problems, ['線上沒有 nope'])
  assert.deepEqual(dropFromLive(on, []).problems, ['沒寫要下架哪一筆'])
  assert.deepEqual(dropFromLive({ ...on, news: [{ key: 'broken' }, ...on.news] }, ['cake-1']).problems, [])
  assert.equal(changeText(changes(on, doc)), '消息：新增 0、修改 0、下架 0\n商品：新增 0、修改 0、下架 1\n  - cake-1\n廣告：新增 0、修改 0、下架 0')
})

test('#6906 指令：檢查、轉檔、下架各走一次；不通過時不寫任何檔', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-6906-'))
  try {
    const at = n => path.join(dir, n), put = (n, v) => { fs.writeFileSync(at(n), JSON.stringify(v)); return at(n) }
    const go = (...argv) => { const lines = []; return { code: run(argv, { log: s => lines.push(s) }), text: lines.join('\n') } }
    const d = put('draft.json', draft()), l = put('live.json', live)
    assert.deepEqual(go('check', d), { code: 0, text: '檢查通過。' })
    const b = go('build', d, '--live', l, '--out', at('v2'))
    assert.equal(b.code, 0)
    assert.match(b.text, /第 2 版轉好了，還沒發佈。\n消息：新增 1[^]*\+ cake-1[^]*這些圖要先放上去：\n {2}\/explore\/img\/cake-1\.webp$/)
    assert.deepEqual(fs.readdirSync(at('v2')).sort(), ['content.json', 'publish.sql'])
    assert.equal(go('drop', at('v2/content.json'), '--key', 'cake-1, ad-1', '--out', at('v3')).code, 0)
    assert.deepEqual([3, [], []], (({ rev, products, ads }) => [rev, products, ads])(JSON.parse(fs.readFileSync(at('v3/content.json'), 'utf8'))))
    const bad = draft(); delete bad.news[0].checked_by
    const no = go('build', put('bad.json', bad), '--live', l, '--out', at('no'))
    assert.equal(no.code, 1)
    assert.match(no.text, /^不能發佈，有 1 個地方要改：\n- 消息第 1 筆/)
    assert.equal(fs.existsSync(at('no')), false)
    for (const argv of [[], ['build', d], ['build', d, '--live', l], ['drop', l], ['send', d]]) assert.deepEqual([go(...argv).code, /用法/.test(go(...argv).text)], [2, true], argv.join(' '))
    fs.writeFileSync(at('half.json'), '{')
    assert.throws(() => go('check', at('half.json')), /不是完整的 JSON/)
    assert.throws(() => go('check', at('none.json')), /讀不到/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
