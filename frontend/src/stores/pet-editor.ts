import { create } from 'zustand'

/**
 * 桌宠设置联动：在设置页调整尺寸/占比/位置/长宽比时，
 * 让页面上的桌宠短暂显示「整体区域」虚线边框。
 */
interface PetEditorState {
  editing: boolean
  flash: () => void
}

let timer: ReturnType<typeof setTimeout> | undefined

export const usePetEditorStore = create<PetEditorState>((set) => ({
  editing: false,
  flash: () => {
    set({ editing: true })
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => set({ editing: false }), 1600)
  },
}))
