import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { PetX } from '@petx/react-native';
import { useTheme } from '@/theme';
import type { AiPetState } from '@/hooks/useLive2DAvatar';
import {
  PET_FRAME_RATIO, PET_STATE_ANIMATION, parseMotionBinding, pickBoundMotion, type PetState,
} from '@/lib/pet-animations';

/** 互动动作（长按）持续时长 */
const INTERACT_MS = 1100;

/**
 * 循环动作：待机、行走、奔跑/等待这类持续循环动作整段循环。
 * 思考 review / 招手 / 跳跃 / 出错 等只播一轮，停在最后一帧等状态切走，
 * 与 Web 端一致，避免同一状态持续期间反复重播看起来像抽搐。
 */
const LOOPING_ACTIONS = new Set(['idle', 'waiting', 'running', 'runningLeft', 'runningRight']);

/** 包内没写动作表时的默认帧数（与 @petx 默认表一致） */
const DEFAULT_FRAMES: Record<string, number> = {
  idle: 6,
  runningRight: 8,
  runningLeft: 8,
  waving: 4,
  jumping: 5,
  failed: 8,
  waiting: 6,
  running: 6,
  review: 6,
};

const DEFAULT_FRAME_INTERVAL = 140;

/**
 * PetX 精灵图桌宠（Codex pet 规格）。
 *
 * 直接渲染精灵图，不用 WebView：无运行库依赖、无后台空转。
 * `active=false` 时把 playing 关掉，帧定时器随之停止。
 */
export function PetXPet({
  pet,
  size,
  active,
  state,
  animation,
  motionTick,
  moveDirection,
  onFit,
  showGuides = false,
}: {
  pet: AiPetState;
  /** 展示宽度（dp），高度按帧比例 208/192 计算 */
  size?: number;
  active: boolean;
  state?: PetState;
  /** 强制播放某个动作（形象工作室试播）；传入后忽略 state */
  animation?: string;
  /** 值变化时播放一次互动动作 */
  motionTick?: number;
  /** 自主活动中的行走方向：优先播行走动作 */
  moveDirection?: 'left' | 'right' | null;
  onFit?: (box: { width: number; height: number; x?: number; y?: number }) => void;
  /** 显示校准光圈：在裁切后的视口上画可视区域边框与脚底基线（工作室预览） */
  showGuides?: boolean;
}) {
  const { colors } = useTheme();
  const width = size ?? pet.size;
  const [interacting, setInteracting] = useState(false);
  /** 顺序播放的游标：每个事件各自推进 */
  const bindingCursor = useRef<Record<string, { index: number }>>({});
  /** 当前状态按绑定取到的动作（null = 该状态没绑动作） */
  const [boundMotion, setBoundMotion] = useState<string | null>(null);
  /** 互动动作的绑定结果（null = 未绑定，走默认 jumping） */
  const [interactMotion, setInteractMotion] = useState<{ handled: boolean; motion: string | null } | null>(null);
  const actionMap = pet.actionMap;

  // 状态变化时解析绑定：顺序播放推进游标、随机播放重新抽；循环播放持续轮播
  useEffect(() => {
    const key = state ?? 'idle';
    const cursor = bindingCursor.current[key] ?? { index: 0 };
    const binding = parseMotionBinding(actionMap?.[key]);
    const motion = binding ? pickBoundMotion(binding, cursor) : null;
    bindingCursor.current[key] = cursor;
    setBoundMotion(motion);
    if (binding?.mode !== 'loop') return;
    const timer = setInterval(() => setBoundMotion(pickBoundMotion(binding, cursor)), 1700);
    return () => clearInterval(timer);
  }, [state, actionMap]);

  // 长按互动：临时切到绑定的互动动作，结束后回到当前状态
  useEffect(() => {
    if (!motionTick) return;
    const cursor = bindingCursor.current.interact ?? { index: 0 };
    const binding = parseMotionBinding(actionMap?.interact);
    const motion = binding ? pickBoundMotion(binding, cursor) : null;
    bindingCursor.current.interact = cursor;
    setInteractMotion(binding ? { handled: true, motion } : null);
    setInteracting(true);
    const timer = setTimeout(() => setInteracting(false), INTERACT_MS);
    return () => clearTimeout(timer);
  }, [motionTick, actionMap]);

  // 校准：按帧内 left~right / top~bottom 裁出可视框；只裁剪，不缩放角色本身（与 Web 端一致）
  const calibLeft = Math.min(95, Math.max(0, pet.calibLeft ?? 0));
  const calibRight = Math.min(100, Math.max(calibLeft + 5, pet.calibRight ?? 100));
  const calibTop = Math.min(95, Math.max(0, pet.calibTop ?? 0));
  const calibBottomRaw = Math.min(100, Math.max(calibTop + 5, pet.calibBottom ?? 100));
  const footPct = Math.min(100, Math.max(0, pet.calibFoot ?? 100));
  const calibBottom = Math.min(calibBottomRaw, Math.max(calibTop + 5, footPct));
  const cropW = Math.max(0.05, (calibRight - calibLeft) / 100);
  const cropH = Math.max(0.05, (calibBottom - calibTop) / 100);
  const offsetX = pet.calibOffsetX ?? 0;
  const offsetY = pet.calibOffsetY ?? 0;
  const cropped = cropW < 0.999 || cropH < 0.999 || offsetX !== 0 || offsetY !== 0;
  const frameWidth = width;
  const frameHeight = width * PET_FRAME_RATIO;
  const boxWidth = Math.max(1, frameWidth * cropW);
  const boxHeight = Math.max(1, frameHeight * cropH);
  const boxX = (width - boxWidth) / 2;
  const boxY = width - boxHeight;

  useEffect(() => {
    onFit?.({ width: boxWidth, height: boxHeight, x: boxX, y: boxY });
  }, [boxWidth, boxHeight, boxX, boxY, onFit]);

  // 动作优先级：试播指定 > 互动 > 行走 > 事件绑定 > 默认状态映射
  const interactAnim = interactMotion?.handled ? interactMotion.motion : 'jumping';
  const animationName =
    animation ??
    (interacting
      ? interactAnim ?? boundMotion ?? PET_STATE_ANIMATION[state ?? 'idle']
      : moveDirection
        ? moveDirection === 'left' ? 'runningLeft' : 'runningRight'
        : boundMotion ?? PET_STATE_ANIMATION[state ?? 'idle']);

  const frames = Math.max(1, DEFAULT_FRAMES[animationName] ?? 6);
  const interval = Math.max(40, pet.frameInterval || DEFAULT_FRAME_INTERVAL);
  const looping = !!animation || LOOPING_ACTIONS.has(animationName);
  const [frame, setFrame] = useState(0);
  /** 帧游标 ref：供动画循环读取，避免切换方向时被重置回第 0 帧 */
  const frameRef = useRef(0);
  const prevActionRef = useRef<string | null>(null);

  // 换动作时从头播；仅左右换向（runningLeft ↔ runningRight）时保持当前步态相位，避免腿部动作抽搐
  useEffect(() => {
    const prev = prevActionRef.current;
    prevActionRef.current = animationName;
    const turning =
      (prev === 'runningLeft' && animationName === 'runningRight') ||
      (prev === 'runningRight' && animationName === 'runningLeft');
    const next = turning ? frameRef.current % frames : 0;
    frameRef.current = next;
    setFrame(next);
  }, [animationName, frames]);

  // 自己推进帧：一次性动作播到最后一帧就停住，循环动作回到第 0 帧
  useEffect(() => {
    if (!active || frames < 2) return;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (!last) last = now;
      const elapsed = now - last;
      if (elapsed < interval) {
        raf = requestAnimationFrame(tick);
        return;
      }
      last += Math.floor(elapsed / interval) * interval;
      let next = frameRef.current + 1;
      if (next >= frames) {
        if (!looping) return;
        next = 0;
      }
      frameRef.current = next;
      setFrame(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, frames, interval, looping, animationName]);

  if (!pet.spriteUrl) return null;

  const sprite = (
    <PetX
      src={pet.spriteUrl}
      animation={animationName}
      frame={frame}
      spriteVersionNumber={pet.spriteVersionNumber}
      frameInterval={interval}
      playing={active}
      size={width}
      // 尊重系统的「减少动态效果」开关：开启时停在第一帧
      respectReduceMotion
    />
  );

  return (
    <View
      style={{
        width,
        height: width,
        alignItems: 'center',
        justifyContent: 'flex-end',
        overflow: 'visible',
      }}
    >
      <View style={{ width: boxWidth, height: boxHeight, overflow: 'hidden' }}>
        {cropped ? (
          <View
            style={{
              position: 'absolute',
              width: frameWidth,
              height: frameHeight,
              left: (offsetX / 100) * frameWidth - (calibLeft / 100) * frameWidth,
              top: (offsetY / 100) * frameHeight - (calibTop / 100) * frameHeight,
            }}
          >
            {sprite}
          </View>
        ) : sprite}
      </View>
      {showGuides && (
        <>
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: boxX,
              top: boxY,
              width: boxWidth,
              height: boxHeight,
              borderWidth: 1,
              borderStyle: 'dashed',
              borderColor: colors.primary,
              borderRadius: 4,
            }}
          />
          {(() => {
            const footY = ((footPct - calibTop) / (calibBottom - calibTop)) * 100;
            if (footY < 0 || footY > 100) return null;
            return (
              <View
                pointerEvents="none"
                style={{
                  position: 'absolute',
                  left: boxX,
                  top: boxY + (boxHeight * footY) / 100,
                  width: boxWidth,
                  height: 1,
                  backgroundColor: colors.primary,
                  opacity: 0.7,
                }}
              />
            );
          })()}
        </>
      )}
    </View>
  );
}
