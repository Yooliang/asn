export function relayUrlSource(url) {
  const value = typeof url === 'string' ? url.trim() : ''
  if (!value) throw new Error('site_official/public/link/config.mjs 的 RELAY_URL 是空的，沒辦法產生畫面要用的後端網址檔')
  return `export const RELAY_URL = ${JSON.stringify(value)}\n`
}
