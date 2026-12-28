import { WEB_LOCK_TEXT } from '../settings/web-lock.mjs'

export const WEB_IDLE_TEXT = Object.freeze({
  title: '網頁自動鎖住',
  label: '網頁沒在使用多久就鎖住畫面',
  note: '網頁超過這段時間沒有人使用，畫面就會鎖住，夥伴照常工作。不管有沒有在使用，最長 14 天要重新登入一次。',
  webOnly: WEB_LOCK_TEXT.readOnly,
  readFailed: '讀不到自動鎖住的時間，請稍後再試。',
  saveFailed: '沒有存成，請稍後再試。',
  options: Object.freeze({ 60: '1 小時', 240: '4 小時', 720: '12 小時', 1440: '1 天', 4320: '3 天', 10080: '7 天' }),
})
