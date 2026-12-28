import { createMessageFind, hitSpot, newFindState } from '../../lib/chat/message-find.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { computed, reactive, watch } from './boot.mjs'
import { openChatAt } from './chat-open.mjs'
import { messageFindApi } from './ops-transport.mjs'

export function useMessageFind({ paneOnly, query, chatQuery, signedIn, paneOf }) {
  const st = reactive(newFindState())
  const { look, type, retry } = createMessageFind({ api: messageFindApi, st })
  watch(computed(() => (paneOnly.value !== '' ? query.value : chatQuery.value)), type, { immediate: true })
  watch(signedIn, () => void look(), { immediate: true })
  const hint = () => (st.on ? { placeholder: t('search.box_hint'), 'aria-label': t('search.box') } : {})
  async function open({ chat, hit }) {
    st.note = chat ? '' : t('search.cannot_open')
    if (chat) await openChatAt(chat.id, hitSpot(hit), paneOf)
  }
  return { st, look, retry, hint, open }
}
