import { EXPLORE_OPEN } from '../core/flags.mjs'
import { getLocal } from '../settings/local-prefs.mjs'

export const EXPLORE_PREVIEW_KEY = 'asnExplorePreview'
export const EXPLORE_TAB = '@explore'

export const explorePreview = storage => getLocal(EXPLORE_PREVIEW_KEY, storage) === '1'
export const exploreOn = storage => EXPLORE_OPEN || explorePreview(storage)
