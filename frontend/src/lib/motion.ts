/** 是否在主题设置中关闭了界面动效 */
export function isMotionOff(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.dataset.motion === 'off'
}

/** 系统减少动态或用户关闭动效时，跳过 JS 动画 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches || isMotionOff()
}
