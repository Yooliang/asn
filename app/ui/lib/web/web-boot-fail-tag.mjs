import { t } from '../i18n/t.mjs'

const SCRIPT = 'shells/web-boot-fail.js'
const STYLE = 'parts/web-boot-fail.css'
export const WEB_BOOT_FAIL_FILES = Object.freeze([SCRIPT, STYLE])
export const WEB_BOOT_FAIL_TEXT = '畫面還沒載完，可能是網路不穩。'
export const webTooOldText = () => t('web.too_old')
const TAG = `<script src="/${SCRIPT}"></script>`
const STYLE_TAG = `<link rel="stylesheet" href="/${STYLE}">`
const HINT = `<div class="web-boot-note" role="alert"><p>${WEB_BOOT_FAIL_TEXT}</p><button type="button" id="boot-retry" class="asn-btn lv-primary">重新整理</button></div>`
const oldNote = () => `<div class="web-old-note" role="alert"><p>${webTooOldText()}</p></div>`
const DESKTOP_HINT_RE = /<div[^>]*>[^<]*請重開 ASN<\/div>\n?/

export function insertWebBootFail(html) {
  const head = /<head[^>]*>(\n<base [^>]*>)?/i.exec(html)
  if (!head || !html.includes('</head>') || !html.includes('</body>')) throw new Error('頁面沒有 head 或 body，插不進網頁載入失敗的說明')
  const at = head.index + head[0].length
  return `${html.slice(0, at)}\n${TAG}${html.slice(at)}`.replace(DESKTOP_HINT_RE, '').replace('</head>', `${STYLE_TAG}\n</head>`).replace('</body>', `${HINT}\n${oldNote()}\n</body>`)
}
