import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

export interface AvatarRenameTarget {
  kind: 'live2d' | 'petx'
  id: string
  /** 形象自带的原始名称 */
  original: string
  /** 当前展示名（自定义名称或原始名称） */
  current: string
}

/** 编辑模型/形象名称的通用弹窗：留空或改回原名即恢复默认 */
export function AvatarRenameDialog({
  target,
  onClose,
  onSave,
}: {
  target: AvatarRenameTarget | null
  onClose: () => void
  onSave: (value: string) => void
}) {
  if (!target) return null
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <RenameForm
        key={`${target.kind}:${target.id}:${target.current}`}
        target={target}
        onClose={onClose}
        onSave={onSave}
      />
    </Dialog>
  )
}

function RenameForm({
  target,
  onClose,
  onSave,
}: {
  target: AvatarRenameTarget
  onClose: () => void
  onSave: (value: string) => void
}) {
  const [value, setValue] = useState(target.current)

  const submit = () => {
    onSave(value)
    onClose()
  }

  return (
    <DialogContent className="z-[80] max-w-sm">
      <DialogHeader>
        <DialogTitle className="text-base">
          编辑{target.kind === 'petx' ? '形象' : '模型'}名称
        </DialogTitle>
        <DialogDescription className="text-xs">
          仅影响本账号的展示名称与助手名称；留空或改回原名「{target.original}」即可恢复默认
        </DialogDescription>
      </DialogHeader>
      <Input
        autoFocus
        value={value}
        maxLength={60}
        placeholder={target.original}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
        className="h-9 text-sm"
      />
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={submit}>
          保存
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
