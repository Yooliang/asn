import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideFor, guideListFor } from '../../ui/lib/mobile/mobile-guides.mjs'
import { groupGuides, markParts, searchGuides } from '../../ui/lib/settings/guide-search.mjs'
import { GUIDES, guideByKey } from '../../ui/lib/settings/guides.mjs'
import { AsnGuidePage } from '../../ui/parts/guide-page.mjs'
import { mountComponent } from '../helpers/render.mjs'

const guides = guideListFor('desktop')
const keys = q => searchGuides(guides, q).map(g => g.key)
const plain = parts => parts.map(p => p.t).join('')

test('#8585 打任何一篇的標題都找得到那一篇，而且排在最前面', () => {
  for (const g of GUIDES) assert.equal(keys(g.title)[0], g.key, g.title)
})

test('#8585 只在內文出現的字也找得到，結果附上那一句、標出找到的字', () => {
  const [hit] = searchGuides(guides, '螢光筆')
  assert.equal(hit.key, 'shot')
  assert.ok(!guideByKey('shot').title.includes('螢光筆') && !guideByKey('shot').sub.includes('螢光筆'))
  assert.match(plain(hit.subParts), /螢光筆/)
  assert.deepEqual(hit.subParts.filter(p => p.hit).map(p => p.t), ['螢光筆'])
})

test('#8585 使用者會打但內文沒有的說法也找得到；打問句、大小寫、全形、多個字都可以', () => {
  assert.ok(keys('踢人').includes('groups'))
  assert.equal(keys('怎麼換帳號？')[0], 'accounts')
  assert.deepEqual(keys('PIN'), keys('ｐｉｎ'))
  assert.ok(keys('手機 通知').includes('notify'))
  assert.ok(keys('手機 通知').length < keys('手機').length)
})

test('#8585 沒打字、只打空白、找不到都不丟錯', () => {
  assert.deepEqual([keys(''), keys('   '), keys('完全沒有這種東西xyz'), keys('怎麼')], [[], [], [], keys('怎麼')])
})

test('#8585 標字：重疊的字連成一段，轉小寫後長度會變的字不亂標', () => {
  assert.deepEqual(markParts('換帳號換', ['換帳', '帳號']), [{ t: '換帳號', hit: true }, { t: '換', hit: false }])
  assert.deepEqual(markParts('İab', ['a']), [{ t: 'İab', hit: false }])
})

test('#8585 沒在找時照分組列出全部，一篇不漏、順序不變', () => {
  assert.deepEqual(groupGuides(guides).flatMap(s => s.items.map(g => g.key)), GUIDES.map(g => g.key))
})

test('#8585 排名：標題符合的在最前，再來是說明和別的說法，只在內文出現的排後面', () => {
  const rankOf = (key, term) => {
    const g = guideByKey(key)
    if (g.title.includes(term)) return 0
    return `${g.sub} ${g.words}`.includes(term) ? 1 : 2
  }
  for (const term of ['通知', '帳號', '群組']) {
    const ranks = keys(term).map(key => rankOf(key, term))
    assert.deepEqual([...new Set(ranks)].sort(), [0, 1, 2], `${term} 三種都要有，這支測試才量得到`)
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), term)
  }
})

test('#8585 內文那一句太長時從符合的字前面一點開始，前面用…代替；夠前面就整句照放', () => {
  for (const term of ['螢光筆', '額度', '終端']) {
    for (const hit of searchGuides(guides, term)) {
      const text = plain(hit.subParts), { sub, blocks } = guideByKey(hit.key)
      if (text === sub) continue
      assert.ok(blocks.some(b => (text.startsWith('…') ? b.t.endsWith(text.slice(1)) : b.t === text)), text)
      assert.ok(text.indexOf(term) <= 13, text)
    }
  }
})

test('#8585 沒有篇目的分類不顯示', () => {
  const one = guides.filter(g => g.key === 'shot')
  assert.deepEqual(groupGuides(one).map(s => s.key), [one[0].group])
  assert.deepEqual(groupGuides([]), [])
})

const type = async (m, text) => { const box = m.find('.guide-search input'); box.value = text; await m.trigger(box, 'input') }

test('#8585 窄畫面：打字只剩找到的，打開一篇再返回，打的字和結果還在；清掉回到全部', async () => {
  const m = mountComponent({
    components: { AsnGuidePage },
    data: () => ({ guides, key: '' }),
    computed: { open() { return this.key ? guideFor(this.key, 'desktop') : null } },
    methods: { back() { this.key = '' } },
    template: '<asn-guide-page :guides="guides" :open="open" @pick="key = $event"></asn-guide-page><button class="back" @click="back"></button>',
  })
  try {
    assert.equal(m.findAll('.m-row-btn').length, GUIDES.length)
    assert.equal(m.findAll('.guide-sec').length, 7)
    await type(m, '螢光筆')
    assert.equal(m.findAll('.m-row-btn').length, keys('螢光筆').length)
    assert.equal(m.find('.guide-hit').textContent, '螢光筆')
    await m.trigger(m.find('.m-row-btn'), 'click')
    assert.equal(m.find('.guide-article h2').textContent, guideByKey('shot').title)
    await m.trigger(m.find('.back'), 'click')
    assert.equal(m.find('.guide-search input').value, '螢光筆')
    assert.equal(m.findAll('.m-row-btn').length, keys('螢光筆').length)
    await type(m, '完全沒有這種東西xyz')
    assert.equal(m.findAll('.m-row-btn').length, 0)
    assert.match(m.find('.asn-status').textContent, /找不到符合的說明/)
    await type(m, '')
    assert.equal(m.findAll('.m-row-btn').length, GUIDES.length)
  } finally { m.unmount() }
})

test('#8585 寬畫面用同一個元件，也能找、點了發出那一篇', async () => {
  const m = mountComponent(AsnGuidePage, { guides, wide: true })
  try {
    assert.equal(m.findAll('.guide-item').length, GUIDES.length)
    await type(m, '換帳號')
    await m.trigger(m.find('.guide-item'), 'click')
    assert.deepEqual(m.emitted('pick'), [['accounts']])
  } finally { m.unmount() }
})

test('#8585 清單捲到下面再打開一篇，從頭看起；返回時清單停在原來的地方', async () => {
  const m = mountComponent({
    components: { AsnGuidePage },
    data: () => ({ guides, key: '' }),
    computed: { open() { return this.key ? guideFor(this.key, 'desktop') : null } },
    template: '<div class="nf-body"><asn-guide-page :guides="guides" :open="open" @pick="key = $event"></asn-guide-page></div><button class="back" @click="key = \'\'"></button>',
  })
  try {
    const box = m.find('.nf-body')
    box.scrollTop = 900
    await m.trigger(m.findAll('.m-row-btn')[20], 'click'); await m.nextTick()
    assert.equal(box.scrollTop, 0)
    box.scrollTop = 300
    await m.trigger(m.find('.back'), 'click'); await m.nextTick()
    assert.equal(box.scrollTop, 900)
  } finally { m.unmount() }
})
