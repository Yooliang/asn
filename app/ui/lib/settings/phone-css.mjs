export const NARROW_PHONE_CSS_ID = 'narrow-phone-css'
export const NARROW_PHONE_PAGE_CSS_ID = 'narrow-phone-page-css'

export function setNarrowPhoneCss(on, doc = globalThis.document, deviceOnly = false) {
  const link = doc?.getElementById?.(NARROW_PHONE_CSS_ID)
  if (link) link.media = on || deviceOnly ? 'all' : 'not all'
  const page = doc?.getElementById?.(NARROW_PHONE_PAGE_CSS_ID)
  if (page) page.media = on ? 'all' : 'not all'
  return !!link
}
