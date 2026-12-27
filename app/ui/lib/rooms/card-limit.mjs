import { t } from '../i18n/t.mjs'

export const CARDS_MAX = 99
const max = CARDS_MAX

export const CARD_LIMIT_TEXT = Object.freeze({
  invite: t('cards.invite_max', { max }),
  inviteBad: t('cards.invite_bad', { max }),
  grantBad: t('cards.grant_bad', { max }),
  defaultBad: t('cards.default_bad', { max }),
  over: t('cards.over_max', { max }),
})

export function cardRoomText(now, mode = 'add') {
  if (!Number.isInteger(now) || now < 0) return t('cards.room_max', { max })
  if (mode === 'set') return t('cards.room_now', { max, now })
  return now < max ? t('cards.room_left', { max, now, left: max - now }) : t('cards.room_full', { max, now })
}
