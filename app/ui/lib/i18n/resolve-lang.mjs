const FIXED = ['zh-Hant', 'en']

export function resolveLang(choice, systemLang) {
  if (FIXED.includes(choice)) return choice
  return typeof systemLang === 'string' && /^zh/i.test(systemLang) ? 'zh-Hant' : 'en'
}
