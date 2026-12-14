import { lazy, Suspense } from 'react'
import { PetXPet } from './PetXPet'
import type { PetState } from '@/lib/pet-animations'
import { useAiAvatarConfig, type AiAvatarConfig } from '@/stores/ai-avatar'
import { usePetxPack } from '@/stores/petx-packs'

/** Live2D 渲染器仍按需加载：pixi / 模型解析体积大，不进入主包 */
const AiPet = lazy(() => import('./AiPet').then((m) => ({ default: m.AiPet })))

interface PetAvatarProps {
  /** 展示尺寸（px） */
  size: number
  /** 是否继续渲染（弹窗打开/页面隐藏时暂停） */
  active: boolean
  state: PetState
  className?: string
  /** 每次递增播放一次互动动作（Live2D 右键/移动端长按） */
  interactTick?: number
  /** 形象实际占用区域，供角标/气泡对齐 */
  onFit?: (box: { width: number; height: number }) => void
  /** PetX 试播：强制某个动作（形象工作室） */
  animation?: string
  /** PetX 显示校准光圈：在裁切后的视口上画边框与脚底基线（形象工作室） */
  showGuides?: boolean
  /** PetX 自主活动：行走方向（决定播哪个行走动作） */
  moveDirection?: 'left' | 'right' | null
  /** 预览用配置覆盖（形象工作室草稿）：不传则读账号已保存配置 */
  config?: AiAvatarConfig
  /** 试播：强制播放某个 Live2D 动作组（形象工作室） */
  motionOverride?: string | null
  /** 试播重播令牌 */
  motionNonce?: number
  /** 暂停渲染（试播暂停按钮） */
  paused?: boolean
  /** 把渲染结果截图存到指定模型名下（AI 形象列表缩略图） */
  snapshotAs?: { modelId: string; entry: string } | null
  /** 递增强制重新截图（保存配置后刷新预览图） */
  captureTick?: number
}

/**
 * 形象渲染分发：按账号配置的 kind 选择 Live2D 或 PetX 精灵图。
 * 两套实现共用 dimension / 状态 / 暂停语义，父组件无需关心具体类型。
 */
export function PetAvatar({ size, active, state, className, interactTick, onFit, animation, showGuides, moveDirection, config, motionOverride, motionNonce, paused, snapshotAs, captureTick }: PetAvatarProps) {
  const storedAvatar = useAiAvatarConfig()
  // 工作室预览用草稿：换模型/改参数立刻生效
  const avatar = config ?? storedAvatar
  const pack = usePetxPack(avatar.kind === 'petx' ? avatar.packId : null)

  if (avatar.kind === 'petx') {
    // 未选择形象包 / 清单尚未加载：渲染为空，由调用方决定是否退化为默认 Bot 按钮
    if (!pack) return null
    return (
      <PetXPet
        pack={pack}
        size={size}
        active={active}
        state={state}
        animation={animation}
        frameInterval={avatar.frameInterval}
        lookDirection={avatar.lookDirection}
        bindings={avatar.actionMap}
        moveDirection={moveDirection}
        interactTick={interactTick}
        calib={{
          left: avatar.calibLeft,
          right: avatar.calibRight,
          top: avatar.calibTop,
          bottom: avatar.calibBottom,
          foot: avatar.calibFoot,
          offsetX: avatar.calibOffsetX,
          offsetY: avatar.calibOffsetY,
        }}
        showGuides={showGuides}
        className={className}
        onFit={onFit}
      />
    )
  }

  return (
    <Suspense fallback={null}>
      <AiPet
        size={size}
        active={active}
        state={state}
        className={className}
        interactTick={interactTick}
        onFit={onFit}
        motionBindings={avatar.actionMap}
        config={config}
        motionOverride={motionOverride}
        motionNonce={motionNonce}
        paused={paused}
        snapshotAs={snapshotAs}
        captureTick={captureTick}
      />
    </Suspense>
  )
}
