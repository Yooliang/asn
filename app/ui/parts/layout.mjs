// 零件元件的版面旗標（#2479 清債）：parts 底下 12 處元件各抄一行 `computed(() => props.layout === 'stack')`（有的還多一行 lay）。
// layout 是 'split'（電腦，預設）或 'stack'（手機）；填別的值一律當 split。Vue 到呼叫時才從全域取（這個檔在 node 也要能載入）。

/** stack：手機版面（layout === 'stack'）。 */
export const useStack = props => globalThis.Vue.computed(() => props.layout === 'stack')

/** stack 加上 lay：樣式用的 class 名（is-stack／is-split）。 */
export const useLayout = props => {
  const stack = useStack(props)
  return { stack, lay: globalThis.Vue.computed(() => (stack.value ? 'is-stack' : 'is-split')) }
}
