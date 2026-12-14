// 把數字夾在 lo～hi 之間（lo > hi 時回 hi）。畫面端只有這一份：截圖標註、截圖框選、看大圖縮放共用（#2785）。
// 注意運算順序（先取下限、再取上限）：顛倒過來的寫法在 lo > hi 時結果不同，不是同一個函式。
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
