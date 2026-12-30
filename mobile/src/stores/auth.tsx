import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as authService from '@/services/auth';
import type { ServerCredential } from '@/services/auth';
import { clearCredential, getCredential, isCredentialExpired, setUnauthorizedHandler } from '@/services/http';
import { hasPalette, useTheme } from '@/theme';
import { fetchMobileThemes } from '@/services/themes';
import { useChatStore } from '@/stores/chat';
import { resetRegisteredCaches } from '@/stores/account-cache';
import type { Server, UserInfo } from '@/types';

interface AuthStore {
  isLoggedIn: boolean;
  user: UserInfo | null;
  /** 兼容字段:派生自 user */
  nickname: string;
  username: string;
  currentServer: Server | null;
  servers: Server[];
  login: (account: string, password: string, serverId: string) => Promise<void>;
  loginWithApiKey: (key: string, serverId: string) => Promise<void>;
  logout: () => Promise<void>;
  switchServer: (id: string) => Promise<void>;
  /** 一键登录:切换服务器 → 用该服务器内置的账号密码(或 API Key)自动登录 */
  quickLogin: (id: string) => Promise<{ ok: boolean; error?: string }>;
  addServer: (name: string, baseUrl: string, cred?: ServerCredential) => Promise<void>;
  updateServer: (id: string, name: string, baseUrl: string, cred?: ServerCredential) => Promise<void>;
  removeServer: (id: string) => Promise<void>;
  refreshServers: () => Promise<void>;
  /** 更新昵称(个人信息页;服务端成功后同步本地 user) */
  updateNickname: (nickname: string) => Promise<void>;
}

const AuthContext = createContext<AuthStore | null>(null);

/**
 * 清空「与账号绑定」的前端缓存(登出 / 切换账号 / 换服务器 / 凭据失效共用)。
 *
 * 分两类:
 *   - 聊天:`useChatStore` 是 zustand(模块级),这里可以直接调;
 *   - 账本 / 流水 / 账户 / 分类:`LedgerProvider` / `RecordsProvider` 是 React Context,
 *     定义在 AuthProvider **内层**,这里拿不到它们的 setter —— 它们在挂载时把清理函数
 *     注册进 `stores/account-cache`,由 `resetRegisteredCaches()` 统一调用。
 *
 * 改为显式清理的原因:原先只清了聊天,账本/流水靠 `isLoggedIn → ledger 清空 →
 * bookId 变空 → records 清空` 的多级 effect 级联推导 —— 能生效,但改动时极易漏掉一环。
 *
 * 本机数据**不在此列**:主题、服务器列表、短信去重标记(`homibook.smsProcessed`)、
 * 分享暂存(`homibook.shareInbox`)都与账号无关,清掉反而会丢用户数据
 * (短信标记清空会让同一批短信重新进入候选,导致重复记账)。
 *
 * 定义为模块级函数(而非 useCallback):这样它不必进各处 useCallback / useEffect 的依赖数组。
 */
function clearAccountCaches() {
  useChatStore.getState().reset();
  resetRegisteredCaches();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const {
    themeId, setThemeId, systemLightTheme, systemDarkTheme, setSystemMapping, setCustomMobileThemes,
  } = useTheme();
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [currentServer, setCurrentServer] = useState<Server | null>(null);
  const [servers, setServers] = useState<Server[]>([]);
  const [ready, setReady] = useState(false);

  // 拉取后端自定义主题（只消费 mobile 定义），刷新移动端调色板注册表
  const loadThemes = useCallback(async () => {
    try {
      const items = await fetchMobileThemes();
      setCustomMobileThemes(items);
    } catch {
      // 离线/旧后端不影响内置主题
    }
  }, [setCustomMobileThemes]);

  // 账号移动端主题同步到本机（独立字段 mobileTheme；旧数据无该字段时从共享的 theme 初始化）
  // lastServerSyncRef:记录最近一次「服务器 → 本机」下行的值,防止上行 effect 把下行误判为本机切换而回传
  const lastServerSyncRef = useRef<string | null>(null);
  const resolveServerMobileTheme = useCallback((me: UserInfo): string => {
    if (typeof me.mobileTheme === 'string' && me.mobileTheme) return me.mobileTheme;
    if (me.theme && (me.theme === 'system' || hasPalette(me.theme))) return me.theme;
    return 'system';
  }, []);
  const syncMobileTheme = useCallback(
    (theme: string) => {
      if (theme !== themeId) {
        lastServerSyncRef.current = theme;
        setThemeId(theme);
      }
    },
    [themeId, setThemeId],
  );

  // 应用服务器返回的用户信息：同步移动端主题、系统映射并刷新自定义主题列表
  const applyServerUser = useCallback(
    (me: UserInfo) => {
      setUser(me);
      syncMobileTheme(resolveServerMobileTheme(me));
      setSystemMapping(me.mobileThemeLight ?? null, me.mobileThemeDark ?? null);
      void loadThemes();
    },
    [syncMobileTheme, resolveServerMobileTheme, setSystemMapping, loadThemes],
  );

  // 本机移动端主题上行:登录态且与账号不一致时上传到服务器(失败静默,不影响本地)
  useEffect(() => {
    if (!isLoggedIn || !user) return;
    const serverTheme = resolveServerMobileTheme(user);
    if (themeId === serverTheme) return; // 已与服务器一致
    if (lastServerSyncRef.current === themeId) return; // 本次变化源自服务器下行,防环
    lastServerSyncRef.current = themeId;
    authService.apiUpdateMobileTheme(themeId).then((updated) => {
      setUser((prev) => (prev ? { ...prev, mobileTheme: updated.mobileTheme } : prev));
    }).catch(() => {});
  }, [themeId, isLoggedIn, user, resolveServerMobileTheme]);

  // 本机「跟随系统」浅色/深色映射上行（独立于 Web 端映射）
  useEffect(() => {
    if (!isLoggedIn || !user) return;
    const serverLight = user.mobileThemeLight ?? '';
    const serverDark = user.mobileThemeDark ?? '';
    if (systemLightTheme === serverLight && systemDarkTheme === serverDark) return;
    authService.apiUpdateMobileThemeMapping(systemLightTheme || null, systemDarkTheme || null).then((updated) => {
      setUser((prev) => (prev
        ? { ...prev, mobileThemeLight: updated.mobileThemeLight, mobileThemeDark: updated.mobileThemeDark }
        : prev));
    }).catch(() => {});
  }, [systemLightTheme, systemDarkTheme, isLoggedIn, user]);

  const refreshServers = useCallback(async () => {
    const [list, cur] = await Promise.all([authService.fetchServers(), authService.getCurrentServer()]);
    setServers(list);
    setCurrentServer(cur);
  }, []);

  // 启动:注册 401 拦截 → 恢复服务器 → 凭据存在则恢复会话
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearCredential();
      setUser(null);
      setIsLoggedIn(false);
      clearAccountCaches(); // 凭据失效等同于登出,同样不能把旧账号的聊天留在界面上
    });
    (async () => {
      await refreshServers();
      void loadThemes();
      const cred = await getCredential();
      // 凭据已过期 → 清除并保持登出,需重新登录
      if (isCredentialExpired(cred)) {
        await clearCredential();
        setReady(true);
        return;
      }
      if (cred) {
        // 凭据未过期 → 直接恢复登录态(本地判断,离线也可进入页面)
        setIsLoggedIn(true);
        // 后台刷新用户信息与主题(失败不登出,真正失效由 401 拦截器兜底)
        authService.apiMe().then((me) => {
          applyServerUser(me);
        }).catch(() => {});
      }
      setReady(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(
    async (account: string, password: string, serverId: string) => {
      clearAccountCaches(); // 换服务器/账号即换账号上下文:清掉上一个账号的聊天内存态
      await authService.switchServer(serverId);
      const me = await authService.apiLogin(account, password);
      // 登录成功后把账号密码写回服务器配置,便于下次选服务器一键登录
      await authService.bindServerCredential(serverId, { account, password });
      // 服务器与登录态同一批更新:避免出现「新账号 + 旧服务器 baseUrl」的中间态,
      // 否则 LedgerProvider 会按错的「服务器+账号」key 读写账本记忆
      const [list, cur] = await Promise.all([authService.fetchServers(), authService.getCurrentServer()]);
      setServers(list);
      setCurrentServer(cur);
      setIsLoggedIn(true);
      applyServerUser(me);
    },
    [applyServerUser],
  );

  const loginWithApiKey = useCallback(
    async (key: string, serverId: string) => {
      clearAccountCaches(); // 同上:API Key 登录也是换账号上下文
      await authService.switchServer(serverId);
      const me = await authService.verifyApiKey(key);
      // 登录成功后把 API Key 写回服务器配置
      await authService.bindServerCredential(serverId, { apiKey: key });
      const [list, cur] = await Promise.all([authService.fetchServers(), authService.getCurrentServer()]);
      setServers(list);
      setCurrentServer(cur);
      setIsLoggedIn(true);
      applyServerUser(me);
    },
    [applyServerUser],
  );

  const logout = useCallback(async () => {
    await authService.apiLogout();
    setUser(null);
    setIsLoggedIn(false);
    clearAccountCaches(); // 登出即换账号上下文:清空聊天,避免再次登录时串号
    // 服务器列表与当前服务器保留,便于下次直接登录
  }, []);

  const switchServer = useCallback(async (id: string) => {
    clearAccountCaches(); // 换服务器 = 换数据源;未登录时是 no-op
    await authService.switchServer(id);
    await refreshServers();
    void loadThemes();
  }, [refreshServers, loadThemes]);

  // 一键登录:切换服务器 → 用该服务器内置的账号密码(或 API Key)自动登录
  const quickLogin = useCallback(
    async (id: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const server = servers.find((s) => s.id === id);
        if (!server) return { ok: false, error: '服务器不存在' };
        const hasCred = !!(server.apiKey || (server.account && server.password));
        clearAccountCaches(); // 一键登录同样是换账号上下文:先清掉上一个账号的账本/聊天
        // 不在切换中途刷新 currentServer:否则会出现「新服务器 baseUrl + 旧账号」的中间态,
        // LedgerProvider 会用旧账号的令牌/账本上下文请求新服务器。服务器与登录态改为末尾同批更新
        await authService.switchServer(id);
        if (!hasCred) {
          // 无完整凭证:退出旧账号会话(旧凭据对新服务器无效),交给登录页手动登录
          await authService.apiLogout().catch(() => {});
          const [list, cur] = await Promise.all([authService.fetchServers(), authService.getCurrentServer()]);
          setServers(list);
          setCurrentServer(cur);
          setUser(null);
          setIsLoggedIn(false);
          return { ok: false, error: '该服务器未配置账号密码或 API Key,请手动登录' };
        }
        // 优先 API Key,其次账号+密码
        const me = server.apiKey
          ? await authService.verifyApiKey(server.apiKey)
          : await authService.apiLogin(server.account!, server.password!);
        const [list, cur] = await Promise.all([authService.fetchServers(), authService.getCurrentServer()]);
        setServers(list);
        setCurrentServer(cur);
        setIsLoggedIn(true);
        applyServerUser(me);
        return { ok: true };
      } catch (e: any) {
        // 切换服务器后认证失败:旧会话与已切换的服务器不匹配,清掉登录态与旧凭据
        clearAccountCaches();
        await authService.apiLogout().catch(() => {});
        const [list, cur] = await Promise.all([
          authService.fetchServers().catch(() => []),
          authService.getCurrentServer().catch(() => null),
        ]);
        setServers(list);
        setCurrentServer(cur);
        setUser(null);
        setIsLoggedIn(false);
        return { ok: false, error: e?.message ?? '登录失败' };
      }
    },
    [servers, applyServerUser],
  );

  const addServer = useCallback(async (name: string, baseUrl: string, cred?: ServerCredential) => {
    await authService.addServer(name, baseUrl, cred);
    await refreshServers();
  }, [refreshServers]);

  const updateServer = useCallback(async (id: string, name: string, baseUrl: string, cred?: ServerCredential) => {
    await authService.updateServer(id, name, baseUrl, cred);
    await refreshServers();
  }, [refreshServers]);

  const removeServer = useCallback(async (id: string) => {
    // 若删的是当前服务器,账号上下文随之失效:一并清缓存,避免残留旧服务器的会话
    clearAccountCaches();
    // 乐观移除:立即从本地 state 移除,确保 UI 即时反馈(再持久化 + 最终同步)
    setServers((prev) => prev.filter((s) => s.id !== id));
    await authService.removeServer(id);
    await refreshServers();
  }, [refreshServers]);

  // 更新昵称:服务端成功后同步本地 user(设置页顶栏/用户卡即时一致)
  const updateNickname = useCallback(async (nickname: string) => {
    const me = await authService.apiUpdateNickname(nickname);
    setUser((prev) => (prev ? { ...prev, nickname: me.nickname } : prev));
  }, []);

  // 注意:useMemo 必须在条件 return 之前调用(不能跳过 hooks)
  const value = useMemo(
    () => ({
      isLoggedIn,
      user,
      nickname: user?.nickname ?? '',
      username: user?.username ?? user?.email ?? '',
      currentServer,
      servers,
      login,
      loginWithApiKey,
      logout,
      switchServer,
      quickLogin,
      addServer,
      updateServer,
      removeServer,
      refreshServers,
      updateNickname,
    }),
    [isLoggedIn, user, currentServer, servers, login, loginWithApiKey, logout, switchServer, quickLogin, addServer, updateServer, removeServer, refreshServers, updateNickname],
  );

  if (!ready) return null;

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
