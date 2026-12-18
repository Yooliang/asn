import { openPlayStore, playUpdateView } from '../../lib/update/play-update.mjs'

export function createPhonePlay({ storeUpdate, rel, version, open, computed }) {
  const view = computed(() => (storeUpdate ? playUpdateView(rel, version()) : null))
  return { view, open: () => { void openPlayStore(open) } }
}
