import { Live2DPet, type PetFitBox } from './Live2DPet';
import { PetXPet } from './PetXPet';
import type { AiPetState } from '@/hooks/useLive2DAvatar';
import type { PetState } from '@/lib/pet-animations';

/**
 * 形象渲染分发：按账号配置（pet.kind）选择 Live2D 或 PetX 精灵图。
 * 两套实现共用尺寸/暂停/状态语义，调用方无需区分具体类型。
 */
export function PetAvatar({
  pet,
  size,
  active = true,
  state = 'idle',
  paused,
  motionTick,
  moveDirection,
  animation,
  onFit,
  showGuides,
}: {
  pet: AiPetState;
  size?: number;
  /** 是否继续渲染（页面/弹窗不可见时传 false） */
  active?: boolean;
  state?: PetState;
  /** 仅作用于 Live2D：停掉网页内 ticker */
  paused?: boolean;
  motionTick?: number;
  /** 自主活动行走方向（PetX 播行走动作） */
  moveDirection?: 'left' | 'right' | null;
  /** PetX 试播：强制某个动作 */
  animation?: string;
  onFit?: (box: PetFitBox) => void;
  /** PetX 校准光圈（形象工作室预览） */
  showGuides?: boolean;
}) {
  if (pet.kind === 'petx') {
    return (
      <PetXPet
        pet={pet}
        size={size}
        active={active && !paused}
        state={state}
        animation={animation}
        motionTick={motionTick}
        moveDirection={moveDirection}
        onFit={onFit}
        showGuides={showGuides}
      />
    );
  }
  return (
    <Live2DPet state={pet} size={size} paused={paused} motionTick={motionTick} onFit={onFit} />
  );
}
