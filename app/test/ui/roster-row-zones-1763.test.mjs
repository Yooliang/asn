import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const CHATS_PAGE = 'data-page="chats"'
const CHATS_DESKTOP = `v-else-if="tab === 'chats'"`
const NARROW_CHATS = '<div class="list" v-if="paneOnly !== \'\'">'
const PARTNER_FOR = 'v-for="g in partnerGroups"'
const GUIDE_CARD = '<new-guide-card'
const SELF_TOKEN = /(?<![\w-])(?:buddy|room-btn|term-buddy)(?![\w-])/
const CLASS_ATTR = /(?:^|[\s<])(?::|v-bind:)?class\s*=\s*(?:"([^"]*)"|'([^']*)')/g

const hasSelfMade = s => [...s.matchAll(CLASS_ATTR)].some(m => SELF_TOKEN.test(m[1] ?? m[2] ?? ''))

const between = (from, to, start = 0) => {
  const a = html.indexOf(from, start)
  assert.ok(a >= 0, `找不到起點標記 ${from}`)
  const b = html.indexOf(to, a + from.length)
  assert.ok(b > a, `找不到終點標記 ${to}`)
  return html.slice(a, b)
}

const chatsPageAt = () => {
  const at = html.indexOf(CHATS_PAGE)
  assert.ok(at >= 0, '找不到對話分頁的頁面標記')
  return at
}

const desktopChats = () => between(CHATS_DESKTOP, GUIDE_CARD, chatsPageAt())
const partners = () => between(PARTNER_FOR, GUIDE_CARD)
const narrowChats = () => between(NARROW_CHATS, '<div class="list chat-list"', chatsPageAt())

const TOGGLE = '="collapsed[g.key] = !collapsed[g.key]"'
const PRESS = 'v-bind="groupHeadPressOf(g)"'

const groupHeadWired = s => {
  const comp = s.match(/<asn-group-head\b[^>]*>/g)
  const own = s.match(/<button\b[^>]*class="g-head"[^>]*>/g)
  if (comp) return comp.every(t => t.includes('@toggle' + TOGGLE) && t.includes(PRESS))
  if (own) return own.every(t => t.includes('@click' + TOGGLE) && t.includes(PRESS))
  return false
}

const rows = s => s.match(/<asn-roster-row[\s>]/g)?.length ?? 0

test('_r5a_1763_分區_對話分頁電腦區塊沒有自刻列_列都是名單列元件', () => {
  const zone = desktopChats()
  assert.ok(zone.length > 500, '對話分頁區塊切太短')
  assert.ok(zone.includes('chatRowsPinned'), '對話分頁區塊沒切到對話名單')
  assert.equal(hasSelfMade(zone), false)
  assert.equal(rows(zone), 2)
  assert.match(zone, /<asn-roster-row v-if="x\.kind === 'room'" kind="room"/)
  assert.match(zone, /<asn-roster-row v-else /)
})

test('_r5a_1763_分區_夥伴頁區塊沒有自刻列_夥伴列與終端列都是名單列元件', () => {
  const zone = partners()
  assert.ok(zone.length > 500, '夥伴頁區塊切太短')
  assert.ok(zone.includes('termsIn(g)'), '夥伴頁區塊沒切到終端列')
  assert.equal(hasSelfMade(zone), false)
  assert.equal(rows(zone), 2)
  assert.match(zone, /<asn-roster-row kind="term"/)
  assert.match(zone, /<asn-roster-row :name="emo\([^"]*c\.nick : nickWithDevice\(c\)\)"/)
})

test('_r5a_1763_分區_窄版對話分支沒有名單也沒有對話列表', () => {
  const zone = narrowChats()
  assert.ok(zone.includes('chatHint'), '窄版對話分支沒切到提示')
  assert.doesNotMatch(zone, /chat-list/)
  assert.equal(rows(zone), 0)
  assert.equal(hasSelfMade(zone), false)
})

test('_r5a_1763_分區_對話列表的樣式只在電腦分支出現一次', () => {
  assert.equal(html.match(/chat-list/g)?.length, 1)
  assert.equal(html.match(/<div class="list chat-list" v-else-if="tab === 'chats'" v-keep-spot>/g)?.length, 1)
})

test('_r5a_1763_分區_自刻列判定_任何標籤的類別詞元都算_不同詞元不誤判', () => {
  assert.equal(hasSelfMade('<div class="buddy chatrow">自刻</div>'), true)
  assert.equal(hasSelfMade('<span class="x room-btn">'), true)
  assert.equal(hasSelfMade('<li :class="\'term-buddy\'">'), true)
  assert.equal(hasSelfMade('<button class="buddy" type="button">'), true)
  assert.equal(hasSelfMade('<li :class="[a ? \'buddy\' : \'\']">'), true)
  assert.equal(hasSelfMade('<asn-roster-row kind="room">'), false)
  assert.equal(hasSelfMade('<div class="buddy-x room-btns">'), false)
})

test('_r5a_1763_分區_夥伴頁分組標頭接了收合與長按_兩種形狀都吃', () => {
  const zone = partners()
  assert.ok(zone.includes('groupHeading(g)'), '夥伴頁區塊沒切到分組標頭')
  assert.equal(groupHeadWired(zone), true)
})

test('_r5a_1763_分區_分組標頭判定_元件與自刻兩種形狀_拿掉接線或標頭都紅', () => {
  const t = '="collapsed[g.key] = !collapsed[g.key]"'
  const p = 'v-bind="groupHeadPressOf(g)"'
  assert.equal(groupHeadWired(`<asn-group-head @toggle${t} ${p}></asn-group-head>`), true)
  assert.equal(groupHeadWired(`<button class="g-head" type="button" @click${t} ${p}>`), true)
  assert.equal(groupHeadWired(`<asn-group-head ${p}></asn-group-head>`), false)
  assert.equal(groupHeadWired(`<asn-group-head @toggle${t}></asn-group-head>`), false)
  assert.equal(groupHeadWired(`<button class="g-head" type="button" ${p}>`), false)
  assert.equal(groupHeadWired(`<button class="g-head" @click${t}>`), false)
  assert.equal(groupHeadWired('<div></div>'), false)
})
