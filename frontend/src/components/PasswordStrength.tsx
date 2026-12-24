import { Check, X } from 'lucide-react'

interface PasswordStrengthProps {
  password: string
}

interface CheckItem {
  label: string
  met: boolean
}

const SEGMENTS = [0, 1, 2, 3]

function getChecks(password: string): CheckItem[] {
  return [
    { label: '至少 8 位字符', met: password.length >= 8 },
    { label: '包含小写字母', met: /[a-z]/.test(password) },
    { label: '包含大写字母', met: /[A-Z]/.test(password) },
    { label: '包含数字', met: /[0-9]/.test(password) },
  ]
}

function getStrength(password: string): { level: string; color: string; score: number } {
  const met = getChecks(password).filter((c) => c.met).length
  if (met <= 1) return { level: '低', color: '#ef4444', score: met }
  if (met <= 3) return { level: '中', color: '#f59e0b', score: met }
  return { level: '高', color: '#22c55e', score: met }
}

export function PasswordStrength({ password }: PasswordStrengthProps) {
  if (!password) return null

  const checks = getChecks(password)
  const strength = getStrength(password)

  return (
    <div className="space-y-1.5">
      {/* 分段强度条：逐段点亮（UI Moments 密码强度效果） */}
      <div className="flex items-center gap-2">
        <div
          className="grid flex-1 grid-cols-4 gap-1.5"
          role="progressbar"
          aria-label="密码强度"
          aria-valuemin={0}
          aria-valuemax={4}
          aria-valuenow={strength.score}
          aria-valuetext={strength.level}
        >
          {SEGMENTS.map((index) => (
            <span
              key={index}
              className="h-1 overflow-hidden rounded-sm"
              style={{ backgroundColor: 'hsl(var(--muted))' }}
            >
              <span
                className="pw-strength-seg block h-full w-full rounded-sm"
                style={{
                  backgroundColor: strength.color,
                  transform: index < strength.score ? 'scaleX(1)' : 'scaleX(0)',
                  transformOrigin: 'left',
                  transitionDelay: `${index * 50}ms`,
                }}
              />
            </span>
          ))}
        </div>
        <span
          className="pw-strength-label w-4 text-center text-xs font-medium tabular-nums"
          style={{ color: strength.color }}
        >
          {strength.level}
        </span>
      </div>

      {/* 校验项 */}
      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
        {checks.map((check) => (
          <div key={check.label} className="flex items-center gap-1 text-xs">
            {check.met ? (
              <Check size={11} style={{ color: '#22c55e' }} />
            ) : (
              <X size={11} style={{ color: 'hsl(var(--muted-foreground))' }} />
            )}
            <span style={{ color: check.met ? '#22c55e' : 'hsl(var(--muted-foreground))' }}>
              {check.label}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
