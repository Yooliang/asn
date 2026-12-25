export const winSize = () => ({ w: window.innerWidth, h: window.innerHeight })
export const winSizeAt = (view, pct) => ({ w: Math.round(view.w * pct / 100), h: Math.round(view.h * pct / 100) })
