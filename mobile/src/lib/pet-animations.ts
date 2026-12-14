/**
 * PetX（Codex pet 精灵图）与助手状态的映射表。
 * 与 Web 端 lib/pet-animations.ts 保持一致，两端动作语义相同。
 */

/** 助手状态（与 Live2D 桌宠保持一致）；done = 回复完成、error = 请求失败 */
export type PetState =
  | 'idle' | 'thinking' | 'tool' | 'streaming' | 'confirming'
  | 'done' | 'error' | 'greet' | 'interrupted' | 'drag';

/** 状态 → 精灵图动作行 */
export const PET_STATE_ANIMATION: Record<PetState, string> = {
  idle: 'idle',
  thinking: 'review',
  tool: 'review',
  streaming: 'running',
  confirming: 'waving',
  done: 'jumping',
  error: 'failed',
  greet: 'waving',
  interrupted: 'waiting',
  drag: 'jumping',
};

/** 动作试播可选动作（形象工作室） */
export const PET_ACTIONS = [
  'idle', 'thinking', 'streaming', 'confirming', 'waving', 'jumping', 'waiting', 'failed',
] as const;
export type PetAction = (typeof PET_ACTIONS)[number];

export const PET_ACTION_LABEL: Record<PetAction, string> = {
  idle: '待机',
  thinking: '思考',
  streaming: '回复中',
  confirming: '待确认',
  waving: '打招呼',
  jumping: '跳跃',
  waiting: '等待',
  failed: '出错',
};

/** 动作 → 精灵图行名（试播用；thinking/streaming 复用助手状态映射） */
export const PET_ACTION_ANIMATION: Record<PetAction, string> = {
  idle: 'idle',
  thinking: 'review',
  streaming: 'running',
  confirming: 'waving',
  waving: 'waving',
  jumping: 'jumping',
  waiting: 'waiting',
  failed: 'failed',
};

/** 精灵图可用的动作行（@petx 默认 9 行） */
export const PET_ANIMATIONS = [
  'idle', 'runningRight', 'runningLeft', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review',
] as const;
export type PetAnimation = (typeof PET_ANIMATIONS)[number];

export const PET_ANIMATION_LABEL: Record<PetAnimation, string> = {
  idle: '待机',
  runningRight: '向右走',
  runningLeft: '向左走',
  waving: '招手',
  jumping: '跳跃',
  failed: '出错',
  waiting: '等待',
  running: '奔跑',
  review: '思考',
};

/**
 * 可绑定事件（助手侧）：形象工作室「映射」页用它把事件绑到具体动作。
 * PetX 绑到动作行；Live2D 绑到动作组名。
 */
export const PET_BIND_EVENTS = [
  'idle', 'thinking', 'tool', 'streaming', 'confirming',
  'done', 'error', 'greet', 'interrupted', 'drag', 'interact',
] as const;
export type PetBindEvent = (typeof PET_BIND_EVENTS)[number];

export const PET_BIND_EVENT_LABEL: Record<PetBindEvent, string> = {
  idle: '待机',
  thinking: '思考',
  tool: '工具执行中',
  streaming: '回复中',
  confirming: '待确认',
  done: '完成',
  error: '出错',
  greet: '打招呼 / 唤醒',
  interrupted: '用户打断',
  drag: '拖动 / 贴边',
  interact: '互动（点击/长按）',
};

/** 精灵图默认绑定 */
export const PET_BIND_DEFAULT_ANIMATION: Record<PetBindEvent, PetAnimation> = {
  idle: 'idle',
  thinking: 'review',
  tool: 'review',
  streaming: 'running',
  confirming: 'waving',
  done: 'jumping',
  error: 'failed',
  greet: 'waving',
  interrupted: 'waiting',
  drag: 'jumping',
  interact: 'jumping',
};

/** Live2D 默认绑定：候选动作组，命中第一个即用 */
export const PET_BIND_DEFAULT_MOTION: Record<PetBindEvent, string[]> = {
  idle: ['Idle', 'idle'],
  thinking: ['FlickHead', 'TapHead', 'flick_head', 'tap_head', 'Idle', 'idle'],
  tool: ['FlickHead', 'TapHead', 'TapBody', 'flick_head', 'tap_head', 'tap_body', 'Idle', 'idle'],
  streaming: ['Talk', 'talk', 'Speak', 'speak', 'TapBody', 'tap_body', 'Idle', 'idle'],
  confirming: ['FlickHead', 'TapHead', 'TapBody', 'flick_head', 'tap_head', 'tap_body', 'Idle', 'idle'],
  done: ['TapBody', 'tap_body', 'FlickHead', 'flick_head', 'Idle', 'idle'],
  error: ['FlickHead', 'TapHead', 'flick_head', 'tap_head', 'Idle', 'idle'],
  greet: ['TapHead', 'FlickHead', 'tap_head', 'flick_head', 'Idle', 'idle'],
  interrupted: ['TapBody', 'TapHead', 'tap_body', 'tap_head', 'Idle', 'idle'],
  drag: ['TapBody', 'tap_body', 'FlickHead', 'flick_head', 'Idle', 'idle'],
  interact: ['TapBody', 'tap_body', 'FlickHead', 'flick_head', 'TapHead', 'tap_head', 'Idle', 'idle'],
};

/** 单帧比例：192 × 208 */
export const PET_FRAME_RATIO = 208 / 192;

/**
 * 动作绑定：一个助手事件可以绑「指定动作 / 顺序播放 / 随机播放 / 循环播放 / 无」。
 * 顺序 = 每次触发播下一个；循环 = 在顺序的基础上持续循环播放整组动作。
 * 存储格式是 JSON（`{"mode":"loop","motions":["Idle","TapBody"]}`），兼容旧格式（纯动作名）。
 */
export type MotionBindMode = 'single' | 'sequence' | 'random' | 'loop' | 'none';

export interface MotionBinding {
  mode: MotionBindMode;
  motions: string[];
}

export const MOTION_BIND_MODE_LABEL: Record<MotionBindMode, string> = {
  single: '指定动作',
  sequence: '顺序播放',
  random: '随机播放',
  loop: '循环播放',
  none: '无',
};

/** 解析绑定值：无法识别时返回 null（交给默认映射） */
export function parseMotionBinding(value: string | null | undefined): MotionBinding | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;
  if (!raw.startsWith('{')) return { mode: 'single', motions: [raw] };
  try {
    const parsed = JSON.parse(raw) as { mode?: unknown; motions?: unknown };
    const mode =
      parsed.mode === 'none' || parsed.mode === 'single' ||
      parsed.mode === 'sequence' || parsed.mode === 'random' || parsed.mode === 'loop'
        ? parsed.mode
        : null;
    if (!mode) return null;
    const motions = Array.isArray(parsed.motions)
      ? parsed.motions.filter((m): m is string => typeof m === 'string' && !!m).slice(0, 24)
      : [];
    if (mode !== 'none' && motions.length === 0) return { mode: 'none', motions: [] };
    return { mode, motions };
  } catch {
    return null;
  }
}

export function serializeMotionBinding(binding: MotionBinding): string {
  if (binding.mode === 'none' || binding.motions.length === 0) {
    return JSON.stringify({ mode: 'none', motions: [] });
  }
  return JSON.stringify({ mode: binding.mode, motions: binding.motions.slice(0, 24) });
}

/** 取本次要播放的动作；顺序模式按游标推进，随机模式每次随机 */
export function pickBoundMotion(binding: MotionBinding, cursor: { index: number }): string | null {
  if (binding.mode === 'none' || binding.motions.length === 0) return null;
  if (binding.mode === 'random') {
    return binding.motions[Math.floor(Math.random() * binding.motions.length)] ?? null;
  }
  if (binding.mode === 'single') return binding.motions[0] ?? null;
  // 顺序播放与循环播放共用游标推进（循环由渲染端持续触发）
  const motion = binding.motions[cursor.index % binding.motions.length] ?? null;
  cursor.index = (cursor.index + 1) % binding.motions.length;
  return motion;
}

/** 绑定值 → 本次播放的动作（无绑定/无动作时返回 null） */
export function resolveBoundMotion(
  value: string | null | undefined,
  cursor: { index: number },
): string | null {
  const binding = parseMotionBinding(value);
  if (!binding) return null;
  return pickBoundMotion(binding, cursor);
}
