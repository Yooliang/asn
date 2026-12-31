import { AVATAR_STYLES } from '../../app/ui/lib/avatar/avatar-styles.mjs'

export const RELAY_URL_FILE = 'relay-url.mjs'
export const LIFF_VENDOR_FILE = 'liff.mjs'
export const WEBP_ENCODER_FILE = 'webp-encoder.mjs'

export const VENDOR_FILES = Object.freeze([
  'vue.global.prod.js',
  RELAY_URL_FILE,
  'dicebear.mjs',
  ...AVATAR_STYLES.filter(s => !s.main).map(s => `dicebear-${s.id}.mjs`),
  'xterm.js',
  'xterm.css',
  LIFF_VENDOR_FILE,
  WEBP_ENCODER_FILE,
])
