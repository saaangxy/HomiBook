import { useEffect, useState } from 'react';
import { fetchAssistantProfile, type AssistantProfile } from '@/services/chat';

/** 与 Web 端一致的默认招呼语；{name} 会替换成助手名称 */
const DEFAULT_NAME = 'AI 财务助手';
const DEFAULT_GREETING =
  '你好，我是 {name}。可以问我：本月花了多少？餐饮超预算了吗？帮我分析一下支出趋势。';

/**
 * 助手名称与打招呼文本（后端按账号保存）。
 * 移动端不支持 Live2D，只同步文案；每次挂载拉取一次，失败时回退默认值。
 */
export function useAssistantProfile() {
  const [profile, setProfile] = useState<AssistantProfile | null>(null);

  useEffect(() => {
    let alive = true;
    fetchAssistantProfile()
      .then((res) => {
        if (alive) setProfile(res);
      })
      .catch(() => {
        /* 拉取失败时使用默认名称与招呼语 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const name = profile?.name?.trim() || DEFAULT_NAME;
  const greeting = (profile?.greeting?.trim() || DEFAULT_GREETING).replace(/\{name\}/g, name);
  return { name, greeting };
}
