import { openPlayStore, playUpdateView } from '../../lib/update/play-update.mjs'

export function createPhonePlay({ isPhone, rel, version, open, computed }) {
  const view = computed(() => (isPhone ? playUpdateView(rel, version()) : null))
  return { view, open: () => { void openPlayStore(open) } }
}
