import { GUIDES, guideByKey } from '../settings/guides.mjs'

export const GUIDE_ENTRY_LABEL = '使用指引'
export const GUIDE_ENTRY_SUB = '名字、群組、常見問題等各功能的說明'

export const GUIDE_FIT = {
  start: { fit: 'part', badge: '部分是電腦版功能', note: '這篇是電腦版的操作說明。大頭貼、狀態在手機的「設定」→「個人」就能改；截圖鈕、視窗外框、視窗模式是電腦版功能，手機沒有。' },
  bridge: { fit: 'desktop', badge: '電腦版功能', note: '電腦只要裝好 ASN 電腦版並登入，開著的 Claude 視窗就會自動出現在名單上，手機不用設定。這篇是電腦上的說明，只供對照。' },
  cloud: { fit: 'part', badge: '部分是電腦版功能', note: '手機的「設定」→「設備」有「＋雲端代理」與「＋雲端設備」：照畫面把說明貼給代理、或把那一行指令貼到主機上，再輸入對方給的 8 碼設備碼就完成；代理也可以改用手動密碼。雲端代理的詳情頁可以撤銷。貼說明與跑指令這兩步在代理或主機那一邊做。' },
  groups: { fit: 'phone', badge: '手機也能用', note: '手機一樣可以建立、加入群組、邀請人、發言。最後一段「AI 視窗自己查群組」是在電腦上打的指令。' },
  faq: { fit: 'phone', badge: '', note: '' },
}

export const WEB_GUIDE_FIT = {
  start: { fit: 'part', badge: '部分是電腦版功能', note: '這篇是電腦版的操作說明。網頁版可以對話、改帳號的名字和外觀；大頭貼、個人訊息、設備的名字要在手機或電腦改，截圖鈕、視窗外框、視窗模式網頁版沒有，貼上圖片一樣可以標註。' },
  bridge: { fit: 'desktop', badge: '電腦版功能', note: '電腦只要裝好 ASN 電腦版並登入，開著的 Claude 視窗就會自動出現在名單上，網頁不用設定。這篇是電腦上的說明，只供對照。' },
  cloud: { fit: 'desktop', badge: '要用手機或電腦', note: '網頁版不能加入雲端代理，下面的步驟請在手機或電腦的 ASN 做。加好之後，網頁的名單上也看得到。' },
  groups: { fit: 'part', badge: '網頁也能用', note: '網頁版一樣可以建立、加入群組、邀請人、發言；要把人移出群組，請到手機或電腦。最後一段「AI 視窗自己查群組」是在電腦上打的指令。' },
  faq: { fit: 'phone', badge: '', note: '' },
}

const FIT = { phone: GUIDE_FIT, web: WEB_GUIDE_FIT }

export const guideListFor = kind => GUIDES.map(({ key, title, sub }) => ({ key, title, sub, ...FIT[kind]?.[key] }))
export function guideFor(key, kind) {
  const guide = guideByKey(key)
  return guide ? { guide, ...FIT[kind]?.[guide.key] } : null
}
export const phoneGuideList = () => guideListFor('phone')
export const phoneGuide = key => guideFor(key, 'phone')
