import * as React from "react"
import * as SwitchPrimitives from "@radix-ui/react-switch"
import { cn } from "@/lib/utils"
import { prefersReducedMotion } from "@/lib/motion"

/** 墨滴开关（UI Moments Ink Switch · MIT）：墨色从滑块处晕开，滑块带水滴收放 */
const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, onCheckedChange, ...props }, ref) => {
  const fillRef = React.useRef<HTMLSpanElement>(null)
  const knobRef = React.useRef<HTMLSpanElement>(null)
  const splashRef = React.useRef<HTMLSpanElement>(null)

  const runMotion = (checked: boolean) => {
    if (typeof window === 'undefined') return
    if (prefersReducedMotion()) return
    const knob = knobRef.current
    const fill = fillRef.current
    const easing = 'cubic-bezier(.2,.75,.25,1)'

    if (knob?.animate) {
      knob.animate(
        [
          { scale: '1 1' },
          { scale: '1.22 .86', offset: 0.32 },
          { scale: '.94 1.06', offset: 0.68 },
          { scale: '1 1' },
        ],
        { duration: 480, easing: 'cubic-bezier(.3,.7,.4,1)' },
      )
    }
    if (fill?.animate) {
      if (checked) {
        fill.animate(
          [
            { clipPath: 'circle(0px at 12px 50%)' },
            { clipPath: 'circle(8px at 12px 50%)', offset: 0.18 },
            { clipPath: 'circle(52px at 12px 50%)' },
          ],
          { duration: 560, easing },
        )
      } else {
        fill.animate(
          [
            { clipPath: 'circle(52px at 32px 50%)' },
            { clipPath: 'circle(12px at 32px 50%)', offset: 0.7 },
            { clipPath: 'circle(0px at 32px 50%)' },
          ],
          { duration: 420, easing: 'cubic-bezier(.5,0,.3,1)' },
        )
      }
    }
    if (checked && splashRef.current) {
      Array.from(splashRef.current.children).forEach((child, index) => {
        const drop = child as HTMLElement
        const angle = ((-60 + index * 60) * Math.PI) / 180
        const x = Math.cos(angle) * (12 + index * 2)
        const y = Math.sin(angle) * 8
        drop.animate(
          [
            { opacity: 1, transform: 'translate(0, 0) scale(1)' },
            { opacity: 1, transform: `translate(${x}px, ${y}px) scale(.9)`, offset: 0.55 },
            { opacity: 0, transform: `translate(${x * 1.25}px, ${y * 1.25}px) scale(0)` },
          ],
          { duration: 420, delay: 30 + index * 26, easing: 'cubic-bezier(.2,.8,.3,1)' },
        )
      })
    }
  }

  const handleCheckedChange = (checked: boolean) => {
    runMotion(checked)
    onCheckedChange?.(checked)
  }

  return (
    <SwitchPrimitives.Root
      ref={ref}
      className={cn(
        "ink-switch peer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
      onCheckedChange={handleCheckedChange}
    >
      <span ref={fillRef} className="ink-switch-fill" aria-hidden="true" />
      <span ref={splashRef} className="ink-switch-splash" aria-hidden="true">
        <i /><i /><i />
      </span>
      <span ref={knobRef} className="ink-switch-knob" aria-hidden="true" />
    </SwitchPrimitives.Root>
  )
})
Switch.displayName = SwitchPrimitives.Root.displayName

export { Switch }
