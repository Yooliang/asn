import { createPointerSort } from '../core/pointer-sort.mjs'

const ROW = '.dv-row[data-dev]:not([data-still]), .m-dv-row[data-dev]:not([data-still])'

export function createGripDrag({ drag, canStart, reorder }) {
  return createPointerSort({
    drag,
    canStart,
    commit: reorder,
    selector: ROW,
    keyAttr: 'dev',
    axis: 'y',
    threshold: 0,
    containerOf: grip => grip.closest('.dv-row, .m-dv-row')?.parentElement,
  })
}
