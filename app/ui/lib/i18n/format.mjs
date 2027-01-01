import { currentLang } from './lang.mjs'
import { formatTokenCount } from '../usage/usage-format.mjs'

const compactEn = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export function formatCount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return ''
  return currentLang() === 'en' ? compactEn.format(Math.floor(n)) : formatTokenCount(n)
}
