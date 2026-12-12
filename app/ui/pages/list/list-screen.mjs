import { pageScreen, windowScreen } from '../../shells/page-screen.mjs'
import { windowPorts as windowApi } from '../../shells/current-shell.mjs'

export const listScreen = windowScreen(pageScreen, windowApi.mainVisible)
export const listVisible = async () => { await listScreen.refresh(); return listScreen.visible() }
