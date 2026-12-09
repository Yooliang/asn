import { capsAndroid } from '../../shells/caps-android.mjs'
import { capsDesktop } from '../../shells/caps-desktop.mjs'
import { SETTING_CATS, catByKey } from '../settings/settings-cats.mjs'
import { catsFor } from '../settings/setting-needs.mjs'
import { MOBILE_SETTING_KEYS } from '../mobile/mobile-settings.mjs'
import { normalizePage, pageLayers, pageTabName } from '../mobile/mobile-fourth.mjs'
import { pageTitle } from '../mobile/mobile-nav.mjs'

export const NARROW_PANEL_LAYOUT = 'stack'

const ALL_KEYS = SETTING_CATS.map(c => c.key)
const capsOf = phone => (phone === true ? capsAndroid : capsDesktop)

export const narrowSettingKeys = ({ phone = false } = {}) => catsFor(capsOf(phone), ALL_KEYS)

export const narrowOnlySettingKeys = ({ phone = false } = {}) => narrowSettingKeys({ phone }).filter(key => !MOBILE_SETTING_KEYS.includes(key))

const isNarrowOnly = (page, ctx) => page?.kind === 'setting' && narrowOnlySettingKeys(ctx).includes(page.cat)

export function narrowNormalizePage(raw, ctx = {}) {
  if (raw?.kind === 'setting' && typeof raw.cat === 'string' && narrowOnlySettingKeys(ctx).includes(raw.cat)) return { kind: 'setting', cat: raw.cat }
  return normalizePage(raw)
}

export function narrowPageLayers(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  if (!page) return []
  return isNarrowOnly(page, ctx) ? [page] : pageLayers(page)
}

export function narrowPageTitle(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  if (!page) return ''
  return isNarrowOnly(page, ctx) ? catByKey(page.cat)?.title ?? '' : pageTitle(page)
}

export function narrowPageTabName(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  return page && !isNarrowOnly(page, ctx) ? pageTabName(page) : ''
}

export const narrowNowPlayingInNotify = (layout, { phone = false } = {}) => layout === NARROW_PANEL_LAYOUT && phone !== true

export function narrowPanelProps(raw, ctx = {}) {
  const page = narrowNormalizePage(raw, ctx)
  if (page?.kind !== 'setting') return null
  return { catKey: page.cat, title: '', layout: NARROW_PANEL_LAYOUT }
}
