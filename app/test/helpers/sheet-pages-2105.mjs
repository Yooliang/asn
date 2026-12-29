const APP_PAGES = ['askpass', 'chat', 'list', 'login', 'onboard', 'panel', 'quota-widget', 'setup-progress', 'toast']
const EVERY_PAGE = [...APP_PAGES, 'liff'].sort()

export const SHEET_PAGES = Object.freeze({
  'parts/about-panel.css': ['list', 'panel'],
  'parts/account-card.css': ['list', 'panel'],
  'parts/ask-box.css': ['chat', 'list'],
  'parts/choice-card.css': ['list'],
  'parts/launch-stage.css': ['list'],
  'parts/parts.css': ['liff', 'list', 'panel'],
  'parts/relogin-drawer.css': ['list'],
  'parts/style-chat-media.css': EVERY_PAGE,
  'parts/style-settings.css': APP_PAGES,
  'parts/style-shell.css': EVERY_PAGE,
  'parts/update-panel.css': ['list', 'panel'],
  'parts/voice-screen.css': ['list'],
  'themes/aero/aero.css': APP_PAGES,
  'themes/base/group.css': ['chat', 'liff', 'list'],
  'themes/base/kit.css': EVERY_PAGE,
  'themes/base/mobile-page.css': ['list'],
  'themes/base/mobile.css': ['liff', 'list', 'panel'],
  'themes/base/shared-look.css': EVERY_PAGE,
  'themes/base/style.css': EVERY_PAGE,
  'themes/line/line.css': APP_PAGES,
  'themes/modern/modern.css': EVERY_PAGE,
  'themes/shared/skin-common.css': EVERY_PAGE,
})

export function pagesOf(sheet) {
  if (!Object.hasOwn(SHEET_PAGES, sheet)) throw new Error(`樣式與頁面對照表沒有 ${sheet}`)
  return SHEET_PAGES[sheet].map(name => `${name}/${name}.html`)
}
export const pathsOf = sheet => pagesOf(sheet).map(page => `pages/${page}`)
