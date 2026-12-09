import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'
import { fetchAssistantProfile, updateAssistantProfile, type AssistantProfile } from '@/api/chat'
import {
  DEFAULT_ASSISTANT_GREETING,
  DEFAULT_ASSISTANT_NAME,
  setAssistantProfileCache,
} from '@/stores/assistant-profile'

const EMPTY_PROFILE: AssistantProfile = { name: '', userAddress: '', promptInjection: '', greeting: '' }
const MAX_INJECTION_LENGTH = 2000
const MAX_GREETING_LENGTH = 200

/**
 * 助手个性化配置：名称、对用户的称呼、自定义提示词注入、打招呼文本。
 * 前三者会写进系统提示词，修改后当前会话的前缀缓存失效；
 * 打招呼文本只影响界面欢迎语，不进提示词。
 */
export function AssistantProfileSettings() {
  const [profile, setProfile] = useState<AssistantProfile>(EMPTY_PROFILE)
  const [saved, setSaved] = useState<AssistantProfile>(EMPTY_PROFILE)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    fetchAssistantProfile()
      .then((res) => {
        if (!alive) return
        setProfile(res)
        setSaved(res)
      })
      .catch(() => {
        if (alive) toast.error('助手个性化配置加载失败')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const patch = (key: keyof AssistantProfile, value: string) => {
    setProfile((prev) => ({ ...prev, [key]: value }))
  }

  const handleSave = async () => {
    if (saving) return
    setSaving(true)
    try {
      const res = await updateAssistantProfile({
        name: profile.name.trim(),
        userAddress: profile.userAddress.trim(),
        promptInjection: profile.promptInjection,
        greeting: profile.greeting,
      })
      setProfile(res)
      setSaved(res)
      setAssistantProfileCache({ name: res.name, greeting: res.greeting })
      toast.success('助手个性化配置已更新')
    } catch {
      toast.error('保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  const dirty =
    profile.name.trim() !== saved.name ||
    profile.userAddress.trim() !== saved.userAddress ||
    profile.promptInjection !== saved.promptInjection ||
    profile.greeting !== saved.greeting

  return (
    <div className="space-y-3 p-3 bg-card border border-border rounded-lg">
      <div className="flex items-center justify-between gap-3">
        <div>
          <Label className="text-xs font-medium">助手个性化</Label>
          <p className="text-xs text-muted-foreground mt-0.5">
            名称、称呼、提示词注入会写入系统提示词；打招呼文本只影响欢迎语。名称留空恢复默认「{DEFAULT_ASSISTANT_NAME}」
          </p>
        </div>
        {loading && <Spinner size="sm" />}
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs">助手名称</Label>
        <Input
          value={profile.name}
          maxLength={20}
          placeholder={DEFAULT_ASSISTANT_NAME}
          disabled={loading || saving}
          onChange={(e) => patch('name', e.target.value)}
          className="h-8 text-sm"
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label className="text-xs">打招呼文本</Label>
          <span className="text-xs tabular-nums text-muted-foreground">
            {profile.greeting.length}/{MAX_GREETING_LENGTH}
          </span>
        </div>
        <Textarea
          value={profile.greeting}
          maxLength={MAX_GREETING_LENGTH}
          rows={2}
          placeholder={DEFAULT_ASSISTANT_GREETING}
          disabled={loading || saving}
          onChange={(e) => patch('greeting', e.target.value)}
          className="text-sm"
        />
        <p className="text-xs text-muted-foreground">
          显示在新对话的欢迎语中，可用 {'{name}'} 代表助手名称；留空使用默认招呼语，不影响提示词缓存
        </p>
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs">模型对我的称呼</Label>
        <Input
          value={profile.userAddress}
          maxLength={20}
          placeholder="例如：主人、小明"
          disabled={loading || saving}
          onChange={(e) => patch('userAddress', e.target.value)}
          className="h-8 text-sm"
        />
        <p className="text-xs text-muted-foreground">留空则不指定；设置后模型会这样称呼你</p>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label className="text-xs">提示词注入</Label>
          <span className="text-xs tabular-nums text-muted-foreground">
            {profile.promptInjection.length}/{MAX_INJECTION_LENGTH}
          </span>
        </div>
        <Textarea
          value={profile.promptInjection}
          maxLength={MAX_INJECTION_LENGTH}
          rows={5}
          placeholder={'可添加人设、规则、注意事项等自定义内容，例如：\n- 人设：你是细心的家庭财务管家\n- 规则：回答尽量简短\n- 注意事项：涉及大额支出时先提醒'}
          disabled={loading || saving}
          onChange={(e) => patch('promptInjection', e.target.value)}
          className="text-sm"
        />
        <p className="text-xs text-muted-foreground">会追加到系统提示词中，按你的要求约束模型行为</p>
      </div>

      <div className="flex items-end justify-between gap-3">
        <p className="text-xs leading-relaxed text-amber-600 dark:text-amber-500">
          修改名称、称呼或提示词注入会改变系统提示词，当前会话的提示缓存将失效，下一轮回复可能需要重新计费或略慢；打招呼文本不影响缓存。
        </p>
        <Button
          type="button"
          size="sm"
          className="h-8 shrink-0"
          disabled={loading || saving || !dirty}
          onClick={() => void handleSave()}
        >
          {saving ? <Spinner size="sm" /> : '保存'}
        </Button>
      </div>
    </div>
  )
}
