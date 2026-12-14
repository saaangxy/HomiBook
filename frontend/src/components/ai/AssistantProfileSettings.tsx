import { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react'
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

const EMPTY_PROFILE: AssistantProfile = { name: '', userAddress: '', promptInjection: '', greeting: '', quickPrompts: [] }
const MAX_INJECTION_LENGTH = 2000
const MAX_GREETING_LENGTH = 200
const MAX_QUICK_PROMPTS = 6
const MAX_QUICK_PROMPT_LENGTH = 50

/** 一行一条，去掉空行，限制条数与单条长度 */
function parseQuickPrompts(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_QUICK_PROMPTS)
    .map((line) => line.slice(0, MAX_QUICK_PROMPT_LENGTH))
}

export interface AssistantProfileSettingsHandle {
  /** 由外层 AI 助手保存按钮统一调用；返回是否保存成功 */
  save: () => Promise<boolean>
}

/**
 * 助手个性化配置：名称、对用户的称呼、自定义提示词注入、打招呼文本。
 * 助手名称与桌宠语气走动态注入；称呼与提示词注入写入系统提示词，修改后当前会话前缀缓存失效；
 * 打招呼文本只影响界面欢迎语，不进提示词。
 * 保存由父级「AI 助手」整体保存按钮统一触发。
 */
export const AssistantProfileSettings = forwardRef<AssistantProfileSettingsHandle>(
  function AssistantProfileSettings(_props, ref) {
    const [profile, setProfile] = useState<AssistantProfile>(EMPTY_PROFILE)
    /** 快捷短语用多行文本编辑（一行一条），保存时再解析成数组 */
    const [quickText, setQuickText] = useState('')
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)

    useEffect(() => {
      let alive = true
      fetchAssistantProfile()
        .then((res) => {
          if (!alive) return
          setProfile(res)
          setQuickText((res.quickPrompts ?? []).join('\n'))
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

    const handleSave = useCallback(async (): Promise<boolean> => {
      if (saving) return false
      setSaving(true)
      try {
        const res = await updateAssistantProfile({
          name: profile.name.trim(),
          userAddress: profile.userAddress.trim(),
          promptInjection: profile.promptInjection,
          greeting: profile.greeting,
          quickPrompts: parseQuickPrompts(quickText),
        })
        setProfile(res)
        setQuickText((res.quickPrompts ?? []).join('\n'))
        setAssistantProfileCache({ name: res.name, greeting: res.greeting, quickPrompts: res.quickPrompts ?? [] })
        return true
      } catch {
        toast.error('助手个性化配置保存失败，请重试')
        return false
      } finally {
        setSaving(false)
      }
    }, [profile, quickText, saving])

    useImperativeHandle(ref, () => ({ save: handleSave }), [handleSave])

    return (
    <div className="space-y-3 p-3 bg-card border border-border rounded-lg">
      <div className="flex items-center justify-between gap-3">
        <div>
          <Label className="text-xs font-medium">助手个性化</Label>
          <p className="text-xs text-muted-foreground mt-0.5">
            名称会动态注入对话上下文，留空时使用已选形象名称，都没有则不追加；称呼、提示词注入写入系统提示词；打招呼文本只影响欢迎语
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
        <div className="flex items-center justify-between">
          <Label className="text-xs">快捷短语</Label>
          <span className="text-xs tabular-nums text-muted-foreground">
            {parseQuickPrompts(quickText).length}/{MAX_QUICK_PROMPTS}
          </span>
        </div>
        <Textarea
          value={quickText}
          maxLength={MAX_QUICK_PROMPTS * (MAX_QUICK_PROMPT_LENGTH + 1)}
          rows={4}
          placeholder={'一行一条，显示在手机端新对话页，点击直接发送，例如：\n本月花了多少？\n餐饮超预算了吗？'}
          disabled={loading || saving}
          onChange={(e) => setQuickText(e.target.value)}
          className="text-sm"
        />
        <p className="text-xs text-muted-foreground">
          最多 {MAX_QUICK_PROMPTS} 条、每条 {MAX_QUICK_PROMPT_LENGTH} 字；留空则不显示快捷短语，只影响界面、不进提示词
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

      <p className="text-xs leading-relaxed text-amber-600 dark:text-amber-500">
        修改称呼或提示词注入会改变系统提示词，当前会话的提示缓存将失效；助手名称与打招呼文本不影响提示词缓存。修改后点击下方「保存配置」统一保存。
      </p>
    </div>
    )
  },
)
