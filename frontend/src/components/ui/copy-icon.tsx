import { cn } from "@/lib/utils"

interface CopyIconProps {
  copied?: boolean
  size?: number
  className?: string
}

/** 复制按钮图标：复制图标缩放隐去、对勾描边出现（UI Moments 原创动效 · MIT） */
export function CopyIcon({ copied = false, size = 14, className }: CopyIconProps) {
  return (
    <span
      className={cn("copy-morph-icon", className)}
      data-done={copied ? "" : undefined}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg className="copy-morph-clip" viewBox="0 0 20 20" style={{ width: '100%', height: '100%' }}>
        <rect x="6.5" y="6.5" width="10" height="10" rx="2.5" />
        <path d="M13.5 6.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v7A1.5 1.5 0 0 0 5 13.5h1.5" />
      </svg>
      <svg className="copy-morph-check" viewBox="0 0 20 20" style={{ width: '100%', height: '100%' }}>
        <path d="M4.5 10.5l3.5 3.5 7.5-8" />
      </svg>
    </span>
  )
}
