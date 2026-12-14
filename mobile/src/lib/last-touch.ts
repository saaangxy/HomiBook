/** 最近一次触摸位置（屏幕坐标 dp）：全局记录，供「向最后操作位置移动」的桌宠活动模式使用 */
export interface TouchPoint {
  x: number
  y: number
}

const listeners = new Set<(point: TouchPoint) => void>();

export function recordTouchPoint(x: number, y: number) {
  const point = { x, y };
  for (const listener of listeners) listener(point);
}

export function subscribeTouchPoint(listener: (point: TouchPoint) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
