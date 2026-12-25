import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, View } from 'react-native';
import Constants from 'expo-constants';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Bot, ChevronDown, ChevronRight, CircleUserRound, ExternalLink, LogOut, MessageSquareText, Mic, Palette, RefreshCw, Server, ServerCog, Smartphone, User } from 'lucide-react-native';
import { useTheme, alpha, haptics } from '@/theme';
import { useAuth } from '@/stores/auth';
import { Screen } from '@/components/Screen';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { AIAssistantSettings } from '@/components/settings/AIAssistantSettings';
import { ConfirmProvider } from '@/components/chrome/ConfirmSheet';
import { useVoiceEnabled } from '@/hooks/useVoiceEnabled';
import { fetchAppVersion, fetchLatestRelease, type LatestRelease } from '@/services/settings';

// 设置分区标题(App / 服务器)
function GroupTitle({ title }: { title: string }) {
  return (
    <Text variant="muted" style={{ fontSize: 12, fontWeight: '600', letterSpacing: 1, marginTop: 8, marginBottom: 8 }}>
      {title}
    </Text>
  );
}

// ── 关于（版本信息 + 图标格） ──
function useAboutInfo() {
  const [serverVersion, setServerVersion] = useState('');
  useEffect(() => { fetchAppVersion().then(setServerVersion); }, []);
  const appVersion = Constants.expoConfig?.version ?? '';

  // 检查更新:由服务端比对 GitHub Release(见 backend/src/services/github-release.ts)。
  // 失败只提示,不抛错、不影响其它功能
  const [release, setRelease] = useState<LatestRelease | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');

  const checkUpdate = useCallback(async () => {
    if (checking) return;
    await haptics.tap();
    setChecking(true);
    setCheckError('');
    try {
      const data = await fetchLatestRelease();
      if (data.error) setCheckError(data.error);
      else setRelease(data);
    } catch (e) {
      setCheckError(e instanceof Error ? e.message : '检查更新失败');
    } finally {
      setChecking(false);
    }
  }, [checking]);

  return { appVersion, serverVersion, release, checking, checkError, checkUpdate };
}

// 设置页(App 本身;服务端管理拆分至 server-settings 页面)
export default function SettingsScreen() {
  const { colors, themeId, palette, resolvedId } = useTheme();
  const { user, nickname, username, currentServer, logout } = useAuth();
  const router = useRouter();
  const isAdmin = user?.role === 'ADMIN';
  const voiceEnabled = useVoiceEnabled();
  const themeName = themeId === 'system' ? '跟随系统' : palette.name;
  const about = useAboutInfo();
  // AI 助手默认折叠收起,点头部展开(展开时才挂载并拉取配置)
  const [aiOpen, setAiOpen] = useState(false);
  /** 从聊天窗口设置入口带 section=ai-assistant 跳转：展开并滚动到 AI 助手配置 */
  const params = useLocalSearchParams<{ section?: string }>();
  const sectionParam = Array.isArray(params.section) ? params.section[0] : params.section;
  const scrollRef = useRef<ScrollView>(null);
  const aiSectionYRef = useRef(0);
  useEffect(() => {
    if (sectionParam !== 'ai-assistant') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAiOpen(true);
    const timers = [120, 360].map((ms) => setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, aiSectionYRef.current - 12), animated: true });
    }, ms));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [sectionParam]);

  return (
    /*
      页面层 ConfirmProvider:AI 助手配置等子组件用 useConfirm() 触发删除二次确认。
      必须包在 Screen 之外 —— ConfirmSheet 用 absoluteFill 定位,若落在 ScrollView 的内容里
      会随内容撑高、弹窗跑到屏幕外(见 ConfirmSheet.tsx 顶部说明)。
    */
    <ConfirmProvider>
    <Screen scroll tabInset scrollRef={scrollRef}>
      {/* key 绑定解析主题:主题切换时整页重挂载,确保卡片样式必然跟随(规避冻结后样式残留) */}
      <View key={resolvedId} className="px-5 pt-4">
        <Text style={{ fontSize: 26, fontWeight: '800', marginBottom: 18 }}>设置</Text>

        {/* 用户(点击进入个人信息:昵称/密码修改) */}
        <FadeInView>
          <Card className="px-5 py-4 mb-4" style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }} onPress={() => { haptics.tap(); router.push('/profile'); }}>
            <View style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
              <CircleUserRound size={28} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 17, fontWeight: '600' }}>{nickname || username}</Text>
              <Text variant="muted" style={{ fontSize: 12, marginTop: 2 }}>@{username}{isAdmin ? ' · 管理员' : ''}</Text>
            </View>
            <ChevronRight size={17} color={colors.mutedForeground} />
          </Card>
        </FadeInView>

        {/* ══ 常用入口（Bento：大卡 + 右列两张小卡） ══ */}
        <FadeInView index={1}>
          <View style={{ flexDirection: 'row', gap: 12, marginBottom: 12 }}>
            {/* 大卡：外观主题（使用频率最高） */}
            <Card
              style={{ flex: 1.15, minHeight: 148, padding: 16, justifyContent: 'space-between' }}
              onPress={() => { haptics.tap(); router.push('/theme'); }}
            >
              <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                <Palette size={19} color={colors.primary} />
              </View>
              <View style={{ gap: 3 }}>
                <Text style={{ fontSize: 16, fontWeight: '600' }}>外观主题</Text>
                <Text variant="muted" style={{ fontSize: 11.5 }} numberOfLines={1}>{themeName}</Text>
              </View>
            </Card>

            {/* 右列：服务器切换 / 短信记账 */}
            <View style={{ flex: 1, gap: 12 }}>
              <Card
                style={{ flex: 1, padding: 14, justifyContent: 'center' }}
                onPress={() => { haptics.tap(); router.push('/server'); }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                    <Server size={16} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14, fontWeight: '600' }}>服务器</Text>
                    <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>{currentServer?.name ?? '未连接'}</Text>
                  </View>
                </View>
              </Card>
              <Card
                style={{ flex: 1, padding: 14, justifyContent: 'center' }}
                onPress={() => { haptics.tap(); router.push('/sms-settings'); }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                    <MessageSquareText size={16} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14, fontWeight: '600' }}>短信记账</Text>
                    <Text variant="muted" style={{ fontSize: 11 }}>仅 Android</Text>
                  </View>
                </View>
              </Card>
            </View>
          </View>
        </FadeInView>

        {/* ══ 语音记账（识别方式：云供应商 / 服务器 ASR / App 本地 ASR） ══ */}
        <FadeInView index={2}>
          <Card style={{ padding: 16, marginBottom: 12 }} onPress={() => { haptics.tap(); router.push('/voice-settings'); }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                <Mic size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600' }}>语音记账</Text>
                <Text variant="muted" style={{ fontSize: 11.5 }} numberOfLines={1}>{voiceEnabled ? '说话记账 · 云 / 服务器 / 本地模型' : '已关闭 · 点击开启'}</Text>
              </View>
              <ChevronRight size={17} color={colors.mutedForeground} />
            </View>
          </Card>
        </FadeInView>

        {/* ══ AI 助手(所有用户可见:每人独立配置自己的模型/Key 与启用开关;服务端级项仅管理员可见) ══ */}
        <View onLayout={(e) => { aiSectionYRef.current = e.nativeEvent.layout.y; }}>
          <GroupTitle title="AI 助手" />
          <FadeInView index={3}>
            <Card className="px-5 py-4 mb-2">
              <Pressable
                onPress={() => {
                  setAiOpen((v) => !v);
                  haptics.tap();
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
              >
                <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                  <Bot size={16} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '500' }}>AI 助手配置</Text>
                  <Text variant="muted" style={{ fontSize: 11.5, marginTop: 1 }}>启用开关、模型与 API Key 配置</Text>
                </View>
                {aiOpen ? <ChevronDown size={16} color={colors.mutedForeground} /> : <ChevronRight size={16} color={colors.mutedForeground} />}
              </Pressable>
              {/* 展开时才挂载,配置随展开懒加载 */}
              {aiOpen && <View style={{ marginTop: 12 }}><AIAssistantSettings /></View>}
            </Card>
          </FadeInView>
        </View>

        {/* ══ 服务器(独立管理页:非管理员进入时按权限过滤下方手风琴项) ══ */}
        <GroupTitle title="服务器" />
        <FadeInView index={5}>
          <Card style={{ padding: 16, marginBottom: 12 }} onPress={() => { haptics.tap(); router.push('/server-settings'); }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                <ServerCog size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600' }}>服务器管理</Text>
                <Text variant="muted" style={{ fontSize: 11.5 }} numberOfLines={1}>
                  {isAdmin ? '通用 · AI · 字典 · 记忆 · 密钥' : 'AI 形象 · AI 记忆 · MCP · 密钥'}
                </Text>
              </View>
              <ChevronRight size={17} color={colors.mutedForeground} />
            </View>
          </Card>
        </FadeInView>

        {/* ══ 关于 ══ */}
        <GroupTitle title="关于" />
        <FadeInView index={6}>
          <Card style={{ padding: 16, marginBottom: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                <Smartphone size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600' }}>HomiBook</Text>
                <Text variant="muted" style={{ fontSize: 11.5 }} numberOfLines={1}>
                  App {about.appVersion ? `v${about.appVersion}` : '—'} · 服务端 {about.serverVersion ? `v${about.serverVersion}` : '—'}
                </Text>
              </View>
              <Pressable onPress={about.checkUpdate} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border }}>
                <RefreshCw size={12} color={colors.primary} />
                <Text style={{ fontSize: 12, color: colors.primary, fontWeight: '600' }}>{about.checking ? '检查中…' : '检查更新'}</Text>
              </Pressable>
            </View>
            {about.release?.latest ? (
              <Pressable
                disabled={!about.release.hasUpdate}
                onPress={() => { Linking.openURL(about.release?.releaseUrl ?? 'https://github.com/saaangxy/HomiBook/releases').catch(() => {}); }}
                style={{ marginTop: 10 }}
              >
                <Text style={{ fontSize: 11.5, color: about.release.hasUpdate ? colors.primary : colors.mutedForeground }}>
                  {about.release.hasUpdate ? `新版本 v${about.release.latest} · 点击前往更新` : `已是最新版本 v${about.release.latest}`}
                </Text>
              </Pressable>
            ) : null}
            {about.checkError ? (
              <Text style={{ fontSize: 11.5, color: colors.destructive, marginTop: 8 }}>{about.checkError}</Text>
            ) : null}
          </Card>

          {/* 两列图标格（对齐「系统工具」的图标墙） */}
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Card style={{ flex: 1, padding: 14, gap: 8 }}>
              <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                <User size={16} color={colors.primary} />
              </View>
              <View style={{ gap: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '600' }}>开发者</Text>
                <Text variant="muted" style={{ fontSize: 11 }}>saaangxy</Text>
              </View>
            </Card>
            <Card style={{ flex: 1, padding: 14, gap: 8 }} onPress={() => { haptics.tap(); Linking.openURL('https://github.com/saaangxy/HomiBook').catch(() => {}); }}>
              <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14) }}>
                <ExternalLink size={16} color={colors.primary} />
              </View>
              <View style={{ gap: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '600' }}>GitHub 仓库</Text>
                <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>saaangxy/HomiBook</Text>
              </View>
            </Card>
          </View>
        </FadeInView>

        {/* 退出 */}
        <FadeInView index={7}>
          <Pressable
            onPress={async () => {
              await logout();
              router.replace('/(auth)/login');
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              paddingVertical: 14,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: colors.expense,
              backgroundColor: colors.card,
              marginTop: 16,
              marginBottom: 24,
            }}
          >
            <LogOut size={16} color={colors.expense} />
            <Text style={{ color: colors.expense, fontSize: 15, fontWeight: '600' }}>退出登录</Text>
          </Pressable>
        </FadeInView>
      </View>
    </Screen>
    </ConfirmProvider>
  );
}
