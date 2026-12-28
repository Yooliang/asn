import { GUIDES, guideByKey } from '../settings/guides.mjs'

export const GUIDE_ENTRY_LABEL = '使用指引'
export const GUIDE_ENTRY_SUB = '每個功能怎麼用、常見問題，可以搜尋'

const NEEDS = { phone: '要用電腦', web: '要用手機或電腦' }

function fitOf(guide, kind) {
  const own = guide[kind]
  if (!own || !NEEDS[kind]) return {}
  const badge = own.fit !== 'desktop' ? '' : guide.phone.fit === 'desktop' ? NEEDS.phone : NEEDS[kind]
  return { fit: own.fit, badge, note: own.note ?? '' }
}

export const guideListFor = kind => GUIDES.map(g => ({ key: g.key, group: g.group, title: g.title, sub: g.sub, ...fitOf(g, kind) }))
export function guideFor(key, kind) {
  const guide = guideByKey(key)
  return guide ? { guide, ...fitOf(guide, kind) } : null
}
export const phoneGuideList = () => guideListFor('phone')
export const phoneGuide = key => guideFor(key, 'phone')
