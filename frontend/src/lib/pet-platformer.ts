/**
 * 精灵图桌宠的「平台跳跃」运动
 *
 *   · 站在某个平台上（卡片上沿或页面底部）时，先在平台上挑一个目标走过去，到了发呆一会儿；
 *   · 每次决定下一步行为时，有概率跳到更高的卡片（抛物线，按两端高差反推起跳速度、落点精确），
 *     或走到卡片边缘再迈出去、自由落体到下方卡片或地面；
 *   · 被拖起来松手后从松手位置直接下落（落地带一次小回弹），不会瞬移回底部；
 *   · 页面底部始终有一层地面，宠物掉下去也会贴住底边。
 */

/** 可站立的页面表面类型 */
export type PetSurfaceKind = 'card' | 'dialog' | 'row' | 'button' | 'chart'

/** 可站立的表面：视口坐标系里的左右范围 + 脚底所贴的地面高度 y */
export interface PetPlatform {
  left: number
  right: number
  top: number
  /** 表面元素的下沿（视口坐标），用于判断鼠标是否落在该元素范围内 */
  bottom?: number
  /** 页面底部地面（不参与边缘迈出） */
  floor?: boolean
  /** 表面类型：卡片 / 弹窗 / 列表行 / 按钮 / 图表 */
  kind?: PetSurfaceKind
  /** 标题或标签（用于贴身互动台词） */
  title?: string
  /** 正文摘要（去空白后的简短内容） */
  summary?: string
}

export interface PetWalker {
  /** 角色左上角坐标（渲染盒左上角） */
  x: number
  y: number
  vx: number
  vy: number
  /** 朝向：-1 左 / 1 右 */
  dir: -1 | 1
  grounded: boolean
  /** 当前站立的平台下标；空中为 -1 */
  platform: number
  /** 站着发呆到什么时候（时间戳 ms） */
  idleUntil: number
  /** 行走目标 x（左上角）；null = 原地发呆 */
  walkTo: number | null
  /** 走到目标后迈出边缘掉下去 */
  stepOff: boolean
  /** 本次腾空已经回弹过一次 */
  bounced: boolean
  /** 主动跳跃时离开的原平台下标：未离开原平台范围前不重新落回原平台，-1 表示无 */
  jumpFrom: number
  /** 主动跳跃的目标平台下标，-1 表示无 */
  jumpTo: number
}

/** 目标点（视口坐标）：桌宠要走向的位置 */
export interface PetTarget {
  x: number
  y: number
}

export interface WalkerFrame {
  dir: -1 | 1
  /** 在空中（播跳跃动作） */
  airborne: boolean
  /** 正在走（播行走动作） */
  walking: boolean
  /** 目标模式：已经到达目标点 */
  arrived?: boolean
}

export interface WalkerOptions {
  platforms: PetPlatform[]
  /** 角色边长（渲染盒宽度 px） */
  size: number
  width: number
  height: number
  /** 行走速度 px/s */
  speed: number
  /** 当前时间戳 ms */
  now: number
  /** 行动频率倍率（0.25~3）：越大停顿越短，默认 1 */
  frequency?: number
  /** 发呆结束后开始行动（走动/跳跃/走出边缘）的概率 0~1，默认 0.9 */
  moveChance?: number
  /** 行动时跳到更高平台的概率 0~1，默认 0.45 */
  hopChance?: number
  /** 行动时走出平台边缘掉落的概率 0~1，默认 0.25 */
  stepOffChance?: number
  /** 目标点（跟随鼠标 / 最后操作位置）：目标模式下朝它移动 */
  target?: PetTarget | null
  /** 是否保留自由随机行动；目标模式传 false，无目标时原地待机 */
  autoBehavior?: boolean
}

const GRAVITY = 2600
/** 一次向上跳的竖直上限：clamp(身高 × 5, 320, 900)，能跨越嵌套卡片区域与整行卡片 */
const JUMP_RISE_MIN = 320
const JUMP_RISE_MAX = 900
const JUMP_RISE_RATIO = 5
/** 跳到隔壁卡片的水平距离上限：clamp(身高 × 1.8, 48, 260) */
const HOP_RADIUS_RATIO = 1.8
const HOP_RADIUS_MIN = 48
const HOP_RADIUS_MAX = 260
/** 跳跃顶点比两端较高者再高出的身高比例（保证跳上更高的卡片时不擦边） */
const HOP_LIFT_RATIO = 0.5
/** 落地后坐着/站着发呆的时长 */
const SIT_DURATION = 900

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** 行为参数归一化：频率限制在 0.25~3，概率缺省/非法回退到默认值 */
function behavior(o: WalkerOptions) {
  const freq = Number(o.frequency)
  const frequency = Number.isFinite(freq) ? clamp(freq, 0.25, 3) : 1
  const pick = (value: number | undefined, fallback: number) => {
    const n = Number(value)
    return Number.isFinite(n) ? clamp(n, 0, 1) : fallback
  }
  return {
    frequency,
    moveChance: pick(o.moveChance, 0.9),
    hopChance: pick(o.hopChance, 0.45),
    stepOffChance: pick(o.stepOffChance, 0.25),
  }
}

/** 停顿/发呆时长：按行动频率缩短 */
function pauseMs(o: WalkerOptions, min: number, span: number): number {
  const { frequency } = behavior(o)
  return (min + Math.random() * span) / frequency
}

/** 底部地面：渲染盒底边正好贴住视口底边（精灵图在盒内底部对齐，裁掉空白后脚底也落在盒底） */
export function floorTop(height: number): number {
  return height
}

/** 只站在页面底部（活动范围 = 页面底部） */
export function floorPlatforms(width: number, height: number): PetPlatform[] {
  return [{ left: 0, right: width, top: floorTop(height), floor: true }]
}

function cleanInlineText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** 读取卡片标题：优先显式标记 / 标题标签，其次加粗短文本，最后取第一行文本 */
function readSurfaceTitle(el: Element): string {
  const explicit = el.querySelector('[data-pet-title]')
  const explicitText = explicit ? cleanInlineText(explicit.textContent ?? '') : ''
  if (explicitText) return explicitText.slice(0, 30)
  const heading = el.querySelector('h1, h2, h3, h4, h5, h6')
  const headingText = heading ? cleanInlineText(heading.textContent ?? '') : ''
  if (headingText) return headingText.slice(0, 30)
  for (const node of Array.from(el.querySelectorAll('.font-semibold, .font-medium'))) {
    const text = cleanInlineText(node.textContent ?? '')
    if (text && text.length <= 30) return text
  }
  const firstLine = ((el as HTMLElement).innerText ?? '')
    .split('\n')
    .map(cleanInlineText)
    .find(Boolean)
  return (firstLine ?? '').slice(0, 30)
}

/** 读取卡片正文摘要（去掉标题前缀，限长） */
function readSurfaceSummary(el: Element, title: string): string {
  const raw = cleanInlineText((el as HTMLElement).innerText ?? '')
  if (!raw) return ''
  const rest = title && raw.startsWith(title) ? raw.slice(title.length).trim() : raw
  return rest.replace(/^[\s:：·-]+/, '').slice(0, 80)
}

/** 可站表面的元素选择器：卡片、弹窗、手风琴、流水行、按钮、图表等 */
const SURFACE_SELECTOR = [
  '.card',
  '[role="dialog"]',
  '[data-pet-platform]',
  'tr',
  '[role="row"]',
  'li',
  '[role="listitem"]',
  '[role="menuitem"]',
  'button',
  '[role="button"]',
  '[role="tab"]',
  'canvas',
  '[data-pet-chart]',
].join(', ')
/** 单次扫描最多保留的候选表面数 */
const MAX_SURFACES = 150

interface SurfaceSpec {
  kind: PetSurfaceKind
  minWidth: number
  minHeight: number
}

/** 判断元素属于哪种可站表面，并给出尺寸门槛 */
function classifySurface(el: Element): SurfaceSpec | null {
  if (el.matches('.card')) return { kind: 'card', minWidth: 120, minHeight: 48 }
  if (el.matches('[role="dialog"]')) return { kind: 'dialog', minWidth: 140, minHeight: 60 }
  if (el.matches('[data-pet-platform]')) {
    const attr = el.getAttribute('data-pet-kind')
    const kind: PetSurfaceKind =
      attr === 'row' || attr === 'button' || attr === 'chart' || attr === 'dialog' ? attr : 'card'
    return { kind, minWidth: kind === 'button' ? 48 : 120, minHeight: kind === 'button' ? 20 : 40 }
  }
  if (el.matches('canvas, [data-pet-chart]')) return { kind: 'chart', minWidth: 80, minHeight: 40 }
  if (el.matches('button, [role="button"], [role="tab"]')) return { kind: 'button', minWidth: 48, minHeight: 20 }
  if (el.matches('tr, [role="row"], li, [role="listitem"], [role="menuitem"]')) return { kind: 'row', minWidth: 120, minHeight: 20 }
  return null
}

/** 按表面类型读取用于互动的标题与摘要 */
function readSurfaceContent(el: Element, kind: PetSurfaceKind): { title: string; summary: string } {
  if (kind === 'row') {
    const text = cleanInlineText((el as HTMLElement).innerText ?? '')
    return { title: text.slice(0, 30), summary: text.slice(30, 110) }
  }
  if (kind === 'button') {
    const visibleText = cleanInlineText((el as HTMLElement).innerText || el.textContent || '')
    const hint = cleanInlineText(el.getAttribute('aria-label') || el.getAttribute('title') || '')
    const label = hint || visibleText
    const parts: string[] = []
    if (visibleText && hint && visibleText !== hint) parts.push(visibleText)
    if (el.matches(':disabled, [aria-disabled="true"]')) parts.push('当前不可点击')
    return { title: label.slice(0, 20), summary: parts.join('；').slice(0, 60) }
  }
  if (kind === 'chart') {
    const card = el.closest('.card, [data-pet-platform]')
    const cardTitle = card ? readSurfaceTitle(card) : ''
    const own = cleanInlineText(el.getAttribute('aria-label') || el.getAttribute('title') || '')
    return { title: cardTitle ? `${cardTitle} · 图表` : '图表', summary: own.slice(0, 60) }
  }
  const title = readSurfaceTitle(el)
  return { title, summary: title ? readSurfaceSummary(el, title) : '' }
}

/**
 * 扫描视口内的可站表面：卡片 / 弹窗 / 手风琴 / 流水行 / 操作按钮 / 图表。
 * 只取看得见、尺寸足够、且上沿在视口内的元素；同时提取标题与摘要，
 * 供桌宠落到上面或右键互动时结合内容说话。
 */
export function scanPetPlatforms(width: number, height: number, size: number): PetPlatform[] {
  const out: PetPlatform[] = []
  const seen = new Set<string>()
  for (const el of Array.from(document.querySelectorAll(SURFACE_SELECTOR))) {
    if (el.closest('[data-pet-layer]')) continue
    const spec = classifySurface(el)
    if (!spec) continue
    const rect = el.getBoundingClientRect()
    if (rect.width < spec.minWidth || rect.height < spec.minHeight) continue
    const top = Math.round(rect.top)
    if (top < 40 || top > height - size - 8) continue
    if (rect.bottom < 0) continue
    const left = Math.max(0, Math.round(rect.left)) + 8
    const right = Math.min(width, Math.round(rect.right)) - 8
    if (right - left < spec.minWidth) continue
    const key = `${left}:${top}:${right}`
    if (seen.has(key)) continue
    // 同一表面上的嵌套元素（如卡片与其标题按钮）上沿几乎重合且横向大幅重叠，只保留外层卡片
    const overlapWidth = (a: PetPlatform, l: number, r: number) =>
      Math.min(a.right, r) - Math.max(a.left, l)
    const duplicated = out.some(
      (p) =>
        Math.abs(p.top - top) <= 2 &&
        overlapWidth(p, left, right) > Math.min(p.right - p.left, right - left) * 0.6,
    )
    if (duplicated) continue
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    seen.add(key)
    const { title, summary } = readSurfaceContent(el, spec.kind)
    out.push({
      left,
      right,
      top,
      bottom: Math.min(height, Math.round(rect.bottom)),
      kind: spec.kind,
      title,
      summary,
    })
    if (out.length >= MAX_SURFACES) break
  }
  out.sort((a, b) => a.top - b.top)
  out.push(...floorPlatforms(width, height))
  return out
}

/** 找到脚下支撑（中心落在表面内、脚底贴近表面高度） */
function findSupport(
  platforms: PetPlatform[],
  centerX: number,
  feetY: number,
  tolerance: number,
): { index: number; top: number; diff: number } | null {
  let best: { index: number; top: number; diff: number } | null = null
  platforms.forEach((p, index) => {
    if (centerX < p.left || centerX > p.right) return
    const diff = Math.abs(p.top - feetY)
    if (diff > tolerance) return
    if (!best || diff < best.diff) best = { index, top: p.top, diff }
  })
  return best
}

/**
 * 创建走动状态：松手时脚底贴近某个平台就直接站住，
 * 否则从松手位置开始自由落体（会先落下来再站稳）。
 */
export function createWalker(x: number, y: number, o: WalkerOptions): PetWalker {
  const w: PetWalker = {
    x: clamp(x, 0, Math.max(0, o.width - o.size)),
    y,
    vx: 0,
    vy: 0,
    dir: Math.random() < 0.5 ? -1 : 1,
    grounded: false,
    platform: -1,
    idleUntil: 0,
    walkTo: null,
    stepOff: false,
    bounced: false,
    jumpFrom: -1,
    jumpTo: -1,
  }
  const snap = Math.min(24, o.size * 0.2)
  const support = findSupport(o.platforms, w.x + o.size / 2, w.y + o.size, snap)
  if (support) {
    w.y = support.top - o.size
    w.platform = support.index
    w.grounded = true
    w.idleUntil = o.now + pauseMs(o, 300, 900)
  } else {
    const floorY = floorTop(o.height) - o.size
    w.y = clamp(w.y, 0, floorY)
  }
  return w
}

/**
 * 重新扫描平台后同步状态（不瞬移）：
 * 站着的平台还在就跟着它的高度走；平台消失了就开始下落。
 */
export function resyncWalker(w: PetWalker, o: WalkerOptions): void {
  if (!w.grounded) return
  const support = findSupport(o.platforms, w.x + o.size / 2, w.y + o.size, 48)
  if (support) {
    w.y = support.top - o.size
    w.platform = support.index
    return
  }
  w.grounded = false
  w.platform = -1
  w.walkTo = null
  w.stepOff = false
  w.vx = 0
  w.vy = 0
  w.jumpTo = -1
}

/**
 * 选一个可达的平台（更高、同高或稍低的卡片/组件），按抛物线算出起跳速度。
 * 支持同层卡片之间的横向跳跃，跳过去时会走空中姿态并播放跳跃动画。
 */
function tryJump(w: PetWalker, o: WalkerOptions): boolean {
  const { platforms, size, width } = o
  const from = platforms[w.platform]
  if (!from) return false
  const feetY = w.y + size
  const center = w.x + size / 2
  const radius = Math.max(HOP_RADIUS_MIN, Math.min(HOP_RADIUS_MAX, size * HOP_RADIUS_RATIO))
  const maxRise = Math.min(JUMP_RISE_MAX, Math.max(JUMP_RISE_MIN, size * JUMP_RISE_RATIO))
  // 允许向下跳足够的落差（卡片行间距常大于 3 倍身高），避免够不到下一层时来回弹跳
  const maxDrop = Math.max(480, Math.min(1200, size * 6))
  const candidates: Array<{ index: number; targetX: number; targetY: number; rise: number; dist: number }> = []
  platforms.forEach((p, index) => {
    if (index === w.platform) return
    // 同高度且横向重叠的表面（嵌套/重复元素）不互相跳
    if (
      Math.abs(p.top - from.top) <= 2 &&
      Math.min(p.right, from.right) > Math.max(p.left, from.left)
    ) {
      return
    }
    const rise = feetY - p.top
    if (rise > maxRise || rise < -maxDrop) return
    const minX = Math.max(0, p.left)
    const maxX = Math.min(width - size, p.right - size)
    if (maxX < minX) return
    const targetX = clamp(w.x, minX, maxX)
    const targetCenter = targetX + size / 2
    const dist = Math.abs(targetCenter - center)
    if (dist > radius) return
    // 与当前平台几乎重合的不当作目标，避免原地起跳
    if (Math.abs(targetX - w.x) < 12 && Math.abs(p.top - from.top) < 12) return
    candidates.push({ index, targetX, targetY: p.top - size, rise, dist })
  })
  if (candidates.length === 0) return false
  // 优先高度差小、距离近的卡片/组件，偶尔尝试更远的
  candidates.sort(
    (a, b) =>
      Math.abs(a.rise) * 0.6 + a.dist - (Math.abs(b.rise) * 0.6 + b.dist),
  )
  const pick = candidates[Math.floor(Math.random() * Math.min(candidates.length, 3))]!

  // 顶点比两端较高者再高 lift，用竖直上抛公式反推水平/竖直初速度
  // 跳向更低平台时不额外上抛，避免半空被更高一层的卡片接住
  const lift =
    pick.targetY > w.y + 2
      ? 0
      : Math.min(size * HOP_LIFT_RATIO, Math.max(0, Math.min(w.y, pick.targetY)))
  const apex = Math.min(w.y, pick.targetY) - lift
  const up = Math.sqrt(2 * GRAVITY * Math.max(1, w.y - apex))
  const time = up / GRAVITY + Math.sqrt((2 * Math.max(0, pick.targetY - apex)) / GRAVITY)
  w.dir = pick.targetX < w.x ? -1 : 1
  w.vx = time > 0 ? (pick.targetX - w.x) / time : 0
  w.vy = -up
  w.jumpFrom = w.platform
  w.jumpTo = pick.index
  w.grounded = false
  w.platform = -1
  w.walkTo = null
  w.stepOff = false
  w.bounced = true
  return true
}

/** 目标点解析结果：落在哪个平台、水平方向和平台高度 */
interface TargetGoal {
  platform: number
  /** 渲染盒左上角目标 x */
  x: number
  /** 目标平台的上沿（脚底高度） */
  top: number
}

/** 把视口坐标目标点解析成「站在哪个平台的哪个 x」：点击卡片内部时落在卡片上沿，空白处落到地面 */
function resolveTargetGoal(o: WalkerOptions, target: PetTarget): TargetGoal {
  const { platforms, size, width, height } = o
  const half = size / 2
  const centerX = clamp(target.x, Math.min(half, width / 2), Math.max(width - half, width / 2))
  let index = -1
  let score = Infinity
  // 优先选目标点所在的元素（鼠标落在卡片/按钮/行内部时，上沿离鼠标最近的那个）
  platforms.forEach((p, i) => {
    if (centerX < p.left || centerX > p.right) return
    if (p.bottom === undefined) return
    if (target.y < p.top - 2 || target.y > p.bottom) return
    const diff = Math.abs(target.y - p.top)
    if (diff < score) {
      score = diff
      index = i
    }
  })
  if (index < 0) {
    // 不在任何元素范围内：选包含该 x 且离目标高度最近的平台（空白处通常落到地面）
    platforms.forEach((p, i) => {
      if (centerX < p.left || centerX > p.right) return
      const diff = Math.abs(p.top - target.y)
      if (diff < score) {
        score = diff
        index = i
      }
    })
  }
  if (index < 0) {
    const floor = platforms.findIndex((p) => p.floor)
    index = floor >= 0 ? floor : Math.max(0, platforms.length - 1)
  }
  const top = platforms[index]?.top ?? floorTop(height)
  return { platform: index, x: clamp(centerX - half, 0, Math.max(0, width - size)), top }
}

/** 解析目标点对应的角色落位（渲染盒左上角坐标），供传送动画提前算起点/终点 */
export function resolveTargetPosition(o: WalkerOptions, target: PetTarget): { x: number; y: number } {
  const goal = resolveTargetGoal(o, target)
  return { x: goal.x, y: goal.top - o.size }
}

/**
 * 直接传送到目标点：落在解析出的平台（卡片上沿/地面）上，
 * 用于活动方式的「传送」移动。
 */
export function teleportWalker(w: PetWalker, o: WalkerOptions, target: PetTarget): void {
  const goal = resolveTargetGoal(o, target)
  const prevX = w.x
  w.x = goal.x
  w.y = goal.top - o.size
  w.vx = 0
  w.vy = 0
  if (goal.x !== prevX) w.dir = goal.x > prevX ? 1 : -1
  w.grounded = true
  w.platform = goal.platform
  w.walkTo = null
  w.stepOff = false
  w.bounced = false
  w.jumpFrom = -1
  w.jumpTo = -1
  w.idleUntil = o.now + pauseMs(o, 300, 700)
}

/** 朝目标平台跳一步：只挑能让自己更靠近目标的平台（贪心寻路） */
function tryJumpToward(w: PetWalker, o: WalkerOptions, goal: TargetGoal): boolean {
  const { platforms, size, width } = o
  const from = platforms[w.platform]
  if (!from) return false
  const feetY = w.y + size
  const center = w.x + size / 2
  const radius = Math.max(HOP_RADIUS_MIN, Math.min(HOP_RADIUS_MAX, size * HOP_RADIUS_RATIO))
  const maxRise = Math.min(JUMP_RISE_MAX, Math.max(JUMP_RISE_MIN, size * JUMP_RISE_RATIO))
  const maxDrop = Math.max(480, Math.min(1200, size * 6))
  const targetBelow = goal.top > feetY + 2
  const currentDist = Math.hypot(w.x - goal.x, feetY - goal.top)
  let best: { index: number; targetX: number; targetTop: number; dist: number } | null = null
  platforms.forEach((p, index) => {
    if (index === w.platform) return
    // 同高度且横向重叠的表面（嵌套/重复元素）不互相跳
    if (
      Math.abs(p.top - from.top) <= 2 &&
      Math.min(p.right, from.right) > Math.max(p.left, from.left)
    ) {
      return
    }
    const rise = feetY - p.top
    // 目标在下方时向下不设落差上限，允许直接落向更低平台/地面（高页面里否则会够不到地面而卡在卡片上）
    if (rise > maxRise || (!targetBelow && rise < -maxDrop)) return
    const minX = Math.max(0, p.left)
    const maxX = Math.min(width - size, p.right - size)
    if (maxX < minX) return
    // 落点优先靠近目标，但必须落在当前跳跃半径内（否则相邻卡片/侧栏会被误判为跳不过去）
    const reachMinX = Math.max(minX, center - radius - size / 2)
    const reachMaxX = Math.min(maxX, center + radius - size / 2)
    if (reachMaxX < reachMinX) return
    const targetX = clamp(goal.x, reachMinX, reachMaxX)
    if (Math.abs(targetX - w.x) < 12 && Math.abs(p.top - from.top) < 12) return
    const dist = Math.hypot(targetX - goal.x, p.top - goal.top)
    // 必须离目标更近，避免在两个平台间来回跳
    if (dist >= currentDist - 6) return
    if (!best || dist < best.dist) best = { index, targetX, targetTop: p.top, dist }
  })
  if (!best) return false
  const pick = best as { index: number; targetX: number; targetTop: number; dist: number }
  const targetY = pick.targetTop - size
  // 跳向更低平台时不额外上抛，避免半空被更高一层的卡片接住
  const lift =
    targetY > w.y + 2
      ? 0
      : Math.min(size * HOP_LIFT_RATIO, Math.max(0, Math.min(w.y, targetY)))
  const apex = Math.min(w.y, targetY) - lift
  const up = Math.sqrt(2 * GRAVITY * Math.max(1, w.y - apex))
  const time = up / GRAVITY + Math.sqrt((2 * Math.max(0, targetY - apex)) / GRAVITY)
  w.dir = pick.targetX < w.x ? -1 : 1
  w.vx = time > 0 ? (pick.targetX - w.x) / time : 0
  w.vy = -up
  w.jumpFrom = w.platform
  w.jumpTo = pick.index
  w.grounded = false
  w.platform = -1
  w.walkTo = null
  w.stepOff = false
  w.bounced = true
  return true
}

/** 目标模式：落地状态下朝目标点移动 / 逐级跳跃 */
function stepToward(
  w: PetWalker,
  dt: number,
  o: WalkerOptions,
  current: PetPlatform,
  minLeft: number,
  maxLeft: number,
): WalkerFrame {
  const { size, speed, width } = o
  const target = o.target
  if (!target) {
    w.walkTo = null
    w.stepOff = false
    return { dir: w.dir, airborne: false, walking: false }
  }
  const goal = resolveTargetGoal(o, target)
  const step = speed * dt

  // 已在目标平台：在平台上走到目标 x，到达后停下待机
  if (w.platform === goal.platform) {
    w.stepOff = false
    const destX = clamp(goal.x, minLeft, maxLeft)
    const dx = destX - w.x
    if (Math.abs(dx) <= 1) {
      w.x = destX
      w.walkTo = null
      return { dir: w.dir, airborne: false, walking: false, arrived: true }
    }
    w.walkTo = destX
    if (Math.abs(dx) <= step) {
      w.x = destX
    } else {
      w.dir = dx > 0 ? 1 : -1
      w.x += w.dir * step
    }
    return { dir: w.dir, airborne: false, walking: true }
  }

  const feetY = w.y + size
  const targetBelow = goal.top > feetY + 2

  // 目标在下方：优先直接跳/落向更低的平台；跳不到时直接走向最近边缘迈出。
  // 不要先对齐目标 x 再走向边缘，否则两段逻辑每帧互相拉扯，会在原地左右抖动。
  if (targetBelow && !current.floor) {
    w.stepOff = false
    if (tryJumpToward(w, o, goal)) {
      return stepAir(w, dt, o)
    }
    const dir =
      goal.x < minLeft ? -1 : goal.x > maxLeft ? 1 : (w.x - minLeft <= maxLeft - w.x ? -1 : 1)
    const edgeX = dir === 1 ? maxLeft : minLeft
    if (Math.abs(edgeX - w.x) > 1) {
      w.walkTo = edgeX
      w.dir = dir
      w.x += dir * Math.min(step, Math.abs(edgeX - w.x))
      return { dir, airborne: false, walking: true }
    }
    // 已在边缘：记录 jumpFrom 后下落，避免落地判定把当前平台重新当作落点（视口边缘无法继续外移时尤其重要）
    const fromIndex = w.platform
    w.x = edgeX
    w.walkTo = null
    w.dir = dir
    w.grounded = false
    w.platform = -1
    w.vy = 0
    w.vx = 0
    w.bounced = false
    w.jumpFrom = fromIndex
    w.jumpTo = -1
    return { dir, airborne: true, walking: false }
  }

  // 不在目标平台（目标在上方或同高）：能沿当前平台朝目标 x 走时先走，避免在卡片之间来回跳
  const destX = clamp(goal.x, minLeft, maxLeft)
  const dx = destX - w.x
  if (Math.abs(dx) > 1) {
    w.walkTo = destX
    w.dir = dx > 0 ? 1 : -1
    w.stepOff = false
    w.x += w.dir * Math.min(step, Math.abs(dx))
    return { dir: w.dir, airborne: false, walking: true }
  }

  // 已到当前平台可走的极限位置：尝试朝目标平台/更近的平台跳一步
  w.walkTo = null
  w.stepOff = false
  if (tryJumpToward(w, o, goal)) {
    return stepAir(w, dt, o)
  }

  // 目标在平台外（例如上方够不着的卡片）：非地面平台走到边缘迈出去往下掉，掉到下一层再继续寻路
  if (!current.floor && Math.abs(goal.x - destX) > 1) {
    const dir = goal.x > w.x ? 1 : -1
    const nextX = clamp(w.x + dir * size * 0.6, 0, Math.max(0, width - size))
    const nextCenter = nextX + size / 2
    if (nextCenter < current.left || nextCenter > current.right) {
      const fromIndex = w.platform
      w.x = nextX
      w.dir = dir
      w.grounded = false
      w.platform = -1
      w.vy = 0
      w.vx = 0
      w.bounced = false
      w.jumpFrom = fromIndex
      w.jumpTo = -1
      return { dir, airborne: true, walking: false }
    }
  }

  // 已在目标 x 附近但平台不可达（例如目标在上方够不着的卡片）：原地等目标更新/超时
  return { dir: w.dir, airborne: false, walking: false }
}

/** 空中阶段：重力积分 + 落到平台上（速度够快先回弹一次） */
function stepAir(w: PetWalker, dt: number, o: WalkerOptions): WalkerFrame {
  const { platforms, size, width, now } = o
  const prevBottom = w.y + size
  w.vy += GRAVITY * dt
  w.x = clamp(w.x + w.vx * dt, 0, Math.max(0, width - size))
  w.y += w.vy * dt
  const bottom = w.y + size
  const center = w.x + size / 2

  if (w.vy >= 0) {
    let landing: { index: number; top: number } | null = null
    const fromPlatform = w.jumpFrom >= 0 ? platforms[w.jumpFrom] : null
    platforms.forEach((p, index) => {
      if (center < p.left || center > p.right) return
      // 主动跳离原平台时，未完全离开原平台水平范围前不重新落回它（否则向下跳会半路被接住）
      if (index === w.jumpFrom) return
      // 同高度的重叠/重复表面不接住（避免跳起后被原平台的副本接回原地，反复原地起跳）
      if (
        fromPlatform &&
        index !== w.jumpTo &&
        Math.abs(p.top - fromPlatform.top) <= 2 &&
        center >= fromPlatform.left &&
        center <= fromPlatform.right
      ) {
        return
      }
      // 之前已经在这个面以下（已经穿过去）或还没落到它上面，都不算
      if (prevBottom > p.top + 1 || bottom < p.top) return
      if (!landing || p.top < landing.top) landing = { index, top: p.top }
    })
    if (landing) {
      const target = landing as { index: number; top: number }
      // 第一次着地按速度做一次小回弹（和插件一样），之后直接停下
      if (!w.bounced && w.vy > 500) {
        w.bounced = true
        w.y = target.top - size
        w.vy = -w.vy * 0.22
        w.vx = 0
        return { dir: w.dir, airborne: true, walking: false }
      }
      w.y = target.top - size
      w.vy = 0
      w.vx = 0
      w.grounded = true
      w.platform = target.index
      w.walkTo = null
      w.stepOff = false
      w.bounced = false
      w.jumpFrom = -1
      w.jumpTo = -1
      w.idleUntil = now + pauseMs(o, SIT_DURATION * 0.6, SIT_DURATION)
      w.dir = Math.random() < 0.5 ? -1 : 1
      return { dir: w.dir, airborne: false, walking: false }
    }
  }
  // 兜底：掉到页面底边就贴住并落地，不飞出屏幕
  const floorY = floorTop(o.height) - size
  if (w.y >= floorY) {
    w.y = floorY
    w.vy = 0
    w.vx = 0
    w.grounded = true
    w.platform = platforms.length - 1
    w.walkTo = null
    w.stepOff = false
    w.bounced = false
    w.jumpFrom = -1
    w.jumpTo = -1
    w.idleUntil = now + pauseMs(o, SIT_DURATION * 0.6, SIT_DURATION)
    w.dir = Math.random() < 0.5 ? -1 : 1
    return { dir: w.dir, airborne: false, walking: false }
  }
  return { dir: w.dir, airborne: true, walking: false }
}

/** 推进一帧：返回这一帧该播什么动作 */
export function stepWalker(w: PetWalker, dt: number, o: WalkerOptions): WalkerFrame {
  const { platforms, size, width, speed, now } = o
  if (!w.grounded) return stepAir(w, dt, o)

  const current = platforms[w.platform]
  if (!current) {
    w.grounded = false
    w.platform = -1
    w.walkTo = null
    w.vy = 0
    return stepAir(w, dt, o)
  }

  // 角色中心允许活动的范围：不超出表面，也不超出视口
  const minCenter = Math.max(current.left, size / 2)
  const maxCenter = Math.min(current.right, width - size / 2)
  const centerMin = Math.min(minCenter, maxCenter)
  const centerMax = Math.max(minCenter, maxCenter)
  const minLeft = centerMin - size / 2
  const maxLeft = centerMax - size / 2

  // 目标模式（跟随鼠标 / 最后操作位置）：无目标时原地待机，有目标时朝目标移动
  if (o.autoBehavior === false) {
    return stepToward(w, dt, o, current, minLeft, maxLeft)
  }

  // 正在走向目标
  if (w.walkTo !== null) {
    const targetX = clamp(w.walkTo, minLeft, maxLeft)
    const dx = targetX - w.x
    const step = speed * dt
    if (Math.abs(dx) <= step) {
      w.x = targetX
      w.walkTo = null
      if (Math.abs(dx) > 0.01) w.dir = dx > 0 ? 1 : -1
      if (w.stepOff) {
        // 走到卡片边缘了：朝外迈一步，让中心离开表面后开始下落
        w.stepOff = false
        const nextX = clamp(w.x + w.dir * size * 0.6, 0, Math.max(0, width - size))
        const nextCenter = nextX + size / 2
        if (nextCenter < current.left || nextCenter > current.right) {
          const fromIndex = w.platform
          w.x = nextX
          w.grounded = false
          w.platform = -1
          w.vy = 0
          w.vx = 0
          w.bounced = false
          w.jumpFrom = fromIndex
          w.jumpTo = -1
          return { dir: w.dir, airborne: true, walking: false }
        }
      }
      w.idleUntil = now + pauseMs(o, 500, 1200)
    } else {
      w.dir = dx > 0 ? 1 : -1
      w.x += w.dir * step
    }
    return { dir: w.dir, airborne: false, walking: w.walkTo !== null }
  }

  // 发呆中
  if (now < w.idleUntil) {
    return { dir: w.dir, airborne: false, walking: false }
  }

  // ── 决定下一步 ──
  const { moveChance, hopChance, stepOffChance } = behavior(o)
  // 0. 先按「开始行动概率」决定要不要动；不动就继续原地发呆
  if (Math.random() >= moveChance) {
    w.idleUntil = now + pauseMs(o, 600, 1200)
    return { dir: w.dir, airborne: false, walking: false }
  }

  // 1. 跳到附近的另一个卡片/组件（更高、同层或稍低都可以，横向跳跃带抛物线）
  if (platforms.length > 1 && Math.random() < hopChance && tryJump(w, o)) {
    return stepAir(w, dt, o)
  }

  // 2. 走到卡片边缘再迈出去掉下
  if (!current.floor && Math.random() < stepOffChance) {
    const leftEdge = minLeft
    const rightEdge = maxLeft
    const edge = Math.abs(w.x - leftEdge) <= Math.abs(w.x - rightEdge) ? leftEdge : rightEdge
    w.walkTo = edge
    w.stepOff = true
    w.dir = edge >= w.x ? 1 : -1
    return { dir: w.dir, airborne: false, walking: true }
  }

  // 3. 在当前平台上挑一个附近的目标走走
  const radius = Math.max(HOP_RADIUS_MIN, Math.min(HOP_RADIUS_MAX, size * HOP_RADIUS_RATIO))
  const nearLeft = Math.max(minLeft, w.x - radius)
  const nearRight = Math.min(maxLeft, w.x + radius)
  let targetX: number
  if (nearRight - nearLeft >= 40 && Math.random() < 0.8) {
    targetX = nearLeft + Math.random() * (nearRight - nearLeft)
  } else {
    targetX = minLeft + Math.random() * Math.max(0, maxLeft - minLeft)
  }
  w.stepOff = false
  if (Math.abs(targetX - w.x) < 24) {
    // 太近就掉头往另一边走
    w.dir = w.dir === 1 ? -1 : 1
    targetX = clamp(w.x + w.dir * radius * 0.6, minLeft, maxLeft)
  }
  w.dir = targetX >= w.x ? 1 : -1
  w.walkTo = targetX
  return { dir: w.dir, airborne: false, walking: true }
}
