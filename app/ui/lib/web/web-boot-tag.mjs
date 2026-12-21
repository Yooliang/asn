export const WEB_BOOT_SRC = '../../lib/web/web-boot.mjs'
const TAG = `<script type="module" src="${WEB_BOOT_SRC}"></script>`

export function insertWebBoot(html) {
  if (html.includes(WEB_BOOT_SRC)) return html
  const head = /<head[^>]*>/i.exec(html)
  if (!head) throw new Error('頁面沒有 head，插不進網頁啟動模組')
  return `${html.slice(0, head.index + head[0].length)}\n${TAG}${html.slice(head.index + head[0].length)}`
}
