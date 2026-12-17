import { createPhoneSaved } from '../../lib/mobile/mobile-saved.mjs'
import { openDownloadsOnPhone, savePhotoOnPhone } from '../../lib/mobile/mobile.mjs'
import { sharePhoto } from '../../lib/photo/photo-inline.mjs'

export function createListPhotoApi({ isPhone, desktop, phone, bridge, log = () => {} }) {
  if (!isPhone) return desktop
  const saved = createPhoneSaved({
    api: phone,
    exportSaved: path => savePhotoOnPhone(path, bridge),
    stillThere: uris => bridge?.exportedStillThere(uris) ?? null,
    log,
  })
  const shell = bridge?.shareFile ?? null
  const canShare = !!shell || typeof globalThis.navigator?.share === 'function'
  return {
    fetch: (id, expiresAt = null) => phone.fetch(id, expiresAt),
    save: saved.save,
    reveal: async () => openDownloadsOnPhone(bridge),
    savedState: saved.savedState,
    savedRecord: saved.savedRecord,
    ...(canShare && { share: (id, name) => sharePhoto({ fetchFull: i => phone.fetch(i, null), id, name, shell }) }),
  }
}
