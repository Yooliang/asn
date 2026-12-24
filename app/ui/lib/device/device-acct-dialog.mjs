// 名單設備標題右鍵「切換這台的 Claude 帳號…」打開的專屬對話框：純邏輯。
// 載入清單、送出切換、等結果都沿用 claude-accounts.mjs 的 remote 狀態（remoteSelect／remoteSwitch），這裡只整理要顯示的字。
import { t } from '../i18n/t.mjs'
import { agoText } from '../account/cloud-invite.mjs'
import { INCOMPLETE_LABEL, INCOMPLETE_REASON, loginIncomplete } from '../account/claude-accounts.mjs'

// 存的登入不完整的帳號：標「登入不完整」、不能選，並寫原因
const incompleteRow = a => (loginIncomplete(a) ? { incomplete: true, incompleteLabel: INCOMPLETE_LABEL, incompleteReason: INCOMPLETE_REASON } : { incomplete: false, incompleteLabel: '', incompleteReason: '' })

export const CONFIRM_NOTE = '送出後，那台電腦會跳出確認視窗，對方按「同意」後才會切換；如果對方設定了信任自己的設備，就會直接切換、不再詢問。'
export const CLOSE_NOTE = '切換後馬上生效，那台電腦開著的 Claude 視窗不用重開。'

export const dialogTitle = label => t('device_account.title', { device: label || t('notice.inbox_watch.part_self') })

// 帳號列的額度（#374）：quotaOf(email) 回 account-roster.mjs 的 rosterQuota（列表裡沒有回 undefined，就不寫額度）
const rowQuota = q => (q ? { quotaText: q.text, quotaMeta: q.meta, quotaStale: q.stale === true } : { quotaText: '', quotaMeta: '', quotaStale: false })

// remote：accounts.state.remote；selected：使用者在清單上選的 email（空＝還沒選）
export function dialogView(remote, selected = '', now = Date.now(), { quotaOf = () => undefined } = {}) {
  const list = Array.isArray(remote?.list) ? remote.list : []
  const cur = list.find(a => a.current)
  const ago = agoText(remote?.reportedAt, now)
  const online = remote?.asnOnline === true
  const pick = list.find(a => a.email === selected && !a.current && !loginIncomplete(a))
  return {
    online,
    onlineText: remote?.loading ? t('ui_kit.loading') : online ? t('device_account.online') : t('device_account.offline'),
    currentText: cur ? t('device_account.current', { account: cur.email }) : t('device_account.current_unknown'),
    reportedText: ago ? t('device_account.reported', { ago }) : t('device_account.never_reported'),
    rows: list.map(a => ({ email: a.email, plan: a.plan || '', current: a.current === true, picked: a === pick, ...incompleteRow(a), ...rowQuota(quotaOf(a.email)) })),
    canSwitch: Boolean(pick) && online && !remote?.busy && !remote?.loading,
    switchEmail: pick ? pick.email : '',
    status: remote?.loading ? '' : remote?.msg || '',
  }
}
