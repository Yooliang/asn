import assert from 'node:assert/strict'
import { openPage } from './live-page.mjs'
import { waitFor } from './wait-for.mjs'

const pid = n => 'p_' + String(n).repeat(20)
const agent = (name, n) => ({ name, status: 'idle', partner_id: pid(n), cwd_label: 'x' })

export async function searchFoldPage(width) {
  const table = {
    relay_list: { members: [{ id: 'P', name: '這台', agents: [agent('佩佩', 1), agent('阿土', 2)], archived_agents: [agent('佩老', 3)] }] },
    relay_inbox: { messages: [] }, relay_chat_history: { messages: [] }, relay_read_sync: { marks: {} }, relay_rooms: { rooms: [] }, relay_sent_status: [],
  }
  const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table, width })
  const { doc, win } = page
  const list = () => doc.querySelector('[data-page="partners"] .list')
  const groups = () => [...list().querySelectorAll(':scope > div')].filter(d => d.querySelector('.g-head')).map(d => ({ head: d.querySelector('.g-head'), title: d.querySelector('.g-head').textContent.replace(/\s+/g, ''), box: d.querySelector('.g-head .box').textContent, open: d.querySelector('ul').style.display !== 'none', names: [...d.querySelectorAll('li')].map(li => ['佩佩', '阿土', '佩老'].find(n => li.textContent.includes(n))) }))
  const find = async text => {
    const box = doc.querySelector('[data-page="partners"] input[aria-label="搜尋聯絡人"]')
    box.value = text
    box.dispatchEvent(new win.Event('input', { bubbles: true }))
    await globalThis.Vue.nextTick()
  }
  const press = async g => { g.head.dispatchEvent(new win.Event('click', { bubbles: true })); await globalThis.Vue.nextTick() }
  await waitFor(() => list() && groups().length === 2, { timeout: 8000, what: '夥伴一組、已封存一組' })
  return { page, groups, find, press }
}

export async function checkSearchFold(width) {
  const { groups, find, press } = await searchFoldPage(width)
  const shape = () => groups().map(g => [g.open, g.box])
  assert.deepEqual(shape(), [[true, '−'], [false, '+']])
  await press(groups()[0])
  assert.deepEqual(shape(), [[false, '+'], [false, '+']])
  await find('佩')
  assert.deepEqual(shape(), [[true, '−'], [true, '−']])
  assert.deepEqual(groups().map(g => g.names), [['佩佩'], ['佩老']])
  await press(groups()[1])
  assert.deepEqual(shape(), [[true, '−'], [false, '+']])
  await find('佩老')
  assert.deepEqual(groups().map(g => [g.names, g.open]), [[['佩老'], true]])
  await find('  ')
  assert.deepEqual(shape(), [[false, '+'], [false, '+']])
  await find('阿土')
  await find('')
  await press(groups()[1])
  assert.deepEqual(shape(), [[false, '+'], [true, '−']])
}
