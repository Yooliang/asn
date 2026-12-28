import account from './guides/account.mjs'
import begin from './guides/begin.mjs'
import chat from './guides/chat.mjs'
import help from './guides/help.mjs'
import partners from './guides/partners.mjs'
import rooms from './guides/rooms.mjs'
import settings from './guides/settings.mjs'

export const GUIDE_GROUPS = [
  { key: 'begin', title: '開始使用', guides: begin },
  { key: 'partners', title: '夥伴', guides: partners },
  { key: 'chat', title: '對話', guides: chat },
  { key: 'groups', title: '群組', guides: rooms },
  { key: 'account', title: '帳號與設備', guides: account },
  { key: 'settings', title: '設定', guides: settings },
  { key: 'help', title: '遇到問題', guides: help },
]

export const ASK_WORDS = /怎麼樣|怎麼|怎樣|如何|為什麼|什麼是|請問|可不可以|可以|嗎|呢|\?/g

export const GUIDES = GUIDE_GROUPS.flatMap(({ key, guides }) => guides.map(g => ({ ...g, group: key })))
export const GUIDE_KEYS = GUIDES.map(g => g.key)
export const guideByKey = key => GUIDES.find(g => g.key === key) ?? null

export function numbered(blocks) {
  let n = 0
  return blocks.map(b => {
    if (b.k === 'h') n = 0
    return { ...b, n: b.k === 'li' ? ++n : 0 }
  })
}
