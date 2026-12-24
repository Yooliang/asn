import { t } from '../i18n/t.mjs'
import { copyText } from '../rooms/groups.mjs'

export const copyLabel = () => t('common.copy')
export const copyCodeTip = () => t('copy_code.tip')
export const COPIED_TEXT = '已複製'
export const COPY_FAILED_TEXT = '複製沒有成功，請手動選取'

const CODE_BLOCK_RE = /<pre class="md-code"><code>[\s\S]*?<\/code><\/pre>/g

export const withCodeCopy = html => String(html).replace(CODE_BLOCK_RE, block => `<div class="md-pre"><button type="button" class="md-copy" aria-label="${copyCodeTip()}">${copyLabel()}</button>${block}</div>`)

export const codeOf = target => {
  const btn = target?.closest?.('.md-copy')
  return btn ? btn.nextElementSibling?.textContent ?? '' : null
}

export async function copyOut(text, { tell, copy = copyText, log = (...a) => console.info(...a) } = {}) {
  try {
    await copy(String(text))
  } catch (e) {
    log('[ASN] 複製失敗', e?.message)
    tell('copy_failed')
    return false
  }
  tell('copy_done')
  return true
}
