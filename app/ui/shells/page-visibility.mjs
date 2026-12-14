export const pageVisibility = Object.freeze({
  hidden: () => document.visibilityState === 'hidden',
  watch: onChange => document.addEventListener('visibilitychange', () => onChange(document.visibilityState === 'visible')),
})
