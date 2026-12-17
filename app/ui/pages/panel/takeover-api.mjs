import { capsDesktop } from '../../shells/caps-desktop.mjs'
import { transportsFor } from '../../shells/transports.mjs'

export const { taskManager: takeoverApi } = transportsFor(capsDesktop).desktopOnly ?? {}
