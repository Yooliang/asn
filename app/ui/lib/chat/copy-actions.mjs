import { copyText } from '../rooms/groups.mjs'
import { showResult } from '../core/ui-kit.mjs'

export const COPY_LABEL = '複製'
export const COPY_CODE_TIP = '複製這段程式碼'
export const COPIED_TEXT = '已複製'
export const COPY_FAILED_TEXT = '複製沒有成功，請手動選取'

const CODE_BLOCK_RE = /<pre class="md-code"><code>[\s\S]*?<\/code><\/pre>/g

export const withCodeCopy = html => String(html).replace(CODE_BLOCK_RE, block => `<div class="md-pre"><button type="button" class="md-copy" aria-label="${COPY_CODE_TIP}">${COPY_LABEL}</button>${block}</div>`)

export const codeOf = target => {
  const btn = target?.closest?.('.md-copy')
  return btn ? btn.nextElementSibling?.textContent ?? '' : null
}

export async function copyOut(text, { copy = copyText, result = showResult, log = (...a) => console.info(...a) } = {}) {
  try {
    await copy(String(text))
  } catch (e) {
    log('[ASN] 複製失敗', e?.message)
    result('fail', COPY_FAILED_TEXT)
    return false
  }
  result('ok', COPIED_TEXT)
  return true
}
