import { useEffect, useState } from 'react';
import { fetchAssistantProfile, type AssistantProfile } from '@/services/chat';
import { avatarDisplayName, fetchLive2DAvatarConfig } from '@/services/live2d';

/** 与 Web 端一致的默认名称与招呼语；{name} 会替换成助手名称 */
const DEFAULT_NAME = 'AI 助手';
const DEFAULT_GREETING =
  '你好，我是 {name}。可以问我：本月花了多少？餐饮超预算了吗？帮我分析一下支出趋势。';
/** 未配置快捷短语时的默认值（与后端 / Web 端一致） */
const DEFAULT_QUICK_PROMPTS = ['本月花了多少？', '餐饮超预算了吗？', '帮我分析支出趋势'];

/**
 * 助手名称与打招呼文本（后端按账号保存）。
 * 名称未配置时回退到所选形象名称，都没有则用默认名称；每次挂载拉取一次，失败时回退默认值。
 */
export function useAssistantProfile() {
  const [profile, setProfile] = useState<AssistantProfile | null>(null);
  const [avatarName, setAvatarName] = useState('');

  useEffect(() => {
    let alive = true;
    void Promise.all([
      fetchAssistantProfile().catch(() => null),
      fetchLive2DAvatarConfig().then((res) => res.config).catch(() => null),
    ]).then(([res, config]) => {
      if (!alive) return;
      if (res) setProfile(res);
      if (config) {
        const id = (config.kind === 'petx' ? config.packId : config.modelId) ?? '';
        const base = (config.kind === 'petx' ? config.packName : config.modelName) || '';
        setAvatarName(avatarDisplayName(id, base, config.avatarNames).trim());
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const name = profile?.name?.trim() || avatarName || DEFAULT_NAME;
  const greeting = (profile?.greeting?.trim() || DEFAULT_GREETING).replace(/\{name\}/g, name);
  // 空数组代表用户在 Web 端主动清空，不能用 ?? 覆盖成默认值
  const quickPrompts = profile?.quickPrompts ?? DEFAULT_QUICK_PROMPTS;
  return { name, greeting, quickPrompts };
}
