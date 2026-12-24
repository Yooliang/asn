import { t } from '../i18n/t.mjs'
export const inviteHeldText = () => t('invite_hold.held')

export function createInviteHold({ reactive, isMain, open, takePending, log }) {
  const st = reactive({ held: false })
  let code = ''
  const clearShell = () => void takePending().catch(e => log(`邀請已開框，但清不掉外殼暫存的那一份：${String(e?.message ?? e)}`))
  const receive = c => {
    if (typeof c !== 'string' || !c) return
    if (isMain()) { open(c); clearShell(); return }
    code = c
    st.held = true
    log(`收到邀請連結時畫面不在名單，先暫存，回到名單後再開加入框（碼長 ${c.length}）`)
  }
  const settle = () => {
    if (!code || !isMain()) return
    const c = code
    code = ''
    st.held = false
    open(c)
    clearShell()
  }
  return { st, receive, settle }
}
