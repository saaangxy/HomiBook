import { Sparkles } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ThemeSettingsPanel } from '@/components/ThemeSettingsPanel'

export function ThemeSettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-10">
          <DialogTitle className="flex items-center gap-2">
            <Sparkles size={18} className="text-primary" />
            主题设置
          </DialogTitle>
          <DialogDescription>
            精细调整主题、主题色、界面动效与交互彩虹光效，修改会立即生效并保存在本机
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <ThemeSettingsPanel />
        </div>
        <DialogFooter className="shrink-0 border-t border-border px-6 py-3">
          <Button size="sm" onClick={() => onOpenChange(false)}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
