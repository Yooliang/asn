import { chatTabSameZone, dropInsertBefore, moveChatTab } from './ctabs.mjs'
import { reorderDevice } from '../device/device-order.mjs'

const MOUSE_PEN = ['mouse', 'pen']

export const chatTabSortOptions = ({ drag, ui, onStart }) => ({
  drag,
  onStart,
  selector: '.ctab[data-tab]',
  keyAttr: 'tab',
  axis: 'x',
  pointerTypes: MOUSE_PEN,
  canStart: () => true,
  canDrop: (from, to) => chatTabSameZone(from, to, ui.pinnedChat),
  commit: (from, to, after) => {
    const r = moveChatTab(ui.tabs, ui.pinnedChat, from, dropInsertBefore(ui.tabs, ui.pinnedChat, to, after))
    ui.pinnedChat = r.pinned
    ui.tabs = r.tabs
  },
})

export const deviceTabSortOptions = ({ drag, selfNode, byDevice, keys, setOrder, onStart }) => ({
  drag,
  onStart,
  selector: '.rtab.dev[data-dev]',
  keyAttr: 'dev',
  axis: 'y',
  pointerTypes: MOUSE_PEN,
  canStart: key => byDevice() && key !== selfNode(),
  commit: (from, to, after) => setOrder(reorderDevice(keys(), from, to, after, { selfNode: selfNode() })),
})
