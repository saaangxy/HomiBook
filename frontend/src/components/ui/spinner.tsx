import { cn } from "@/lib/utils"
import * as React from "react";

interface SpinnerProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: "sm" | "default" | "lg"
}

const SPINNER_SIZE = {
  sm: 16,
  default: 24,
  lg: 32,
} as const

export function Spinner({ className, size = "default", ...props }: SpinnerProps) {
  return (
    <div
      role="status"
      className={cn("flex items-center justify-center", className)}
      {...props}
    >
      {/* 原创加载动效「潮环」（UI Moments · MIT），颜色继承 currentColor */}
      <span
        className="um-tide-ring text-muted-foreground"
        aria-hidden="true"
        style={
          {
            "--um-size": `${SPINNER_SIZE[size]}px`,
            "--um-period": "1.6s",
          } as React.CSSProperties
        }
      >
        <span className="track" />
        <span className="arc" />
      </span>
      <span className="sr-only">加载中...</span>
    </div>
  )
}
