export const PARTNER_NAME_MAX = 60
export const LABEL_HIDDEN_MARKS = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g
const SEEN = /[^\p{Cc}\p{Cf}\p{Z}\p{M}\u115f\u1160\u2800\u3164\uffa0]/u
export const visibleName = raw => {
  const name = typeof raw === 'string' ? raw.replace(LABEL_HIDDEN_MARKS, '').trim() : ''
  return SEEN.test(name) ? name : ''
}
