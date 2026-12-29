import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Ledger } from '@/types';
import { createBookApi, fetchBooks } from '@/services/records';
import { secureGet, secureSet } from '@/services/storage';
import { saveAutoBookBookId } from '@/services/auto-book-keys';
import { useAuth } from '@/stores/auth';
import { registerAccountCache } from '@/stores/account-cache';

// 账本域 store:当前账本 / 账本列表 / 切换与刷新的唯一数据源。
// chrome(UIShellProvider)转发本 store 供既有 useUIShell() 消费者使用;
// 数据层(stores/records 等)直接依赖本 store,避免状态层反向依赖 UI 壳层。

// 记住每个服务器+账号最后使用的账本:key 按服务器 baseUrl 与账号区分(避免跨账号串用无权账本)
const ledgerKey = (baseUrl: string, account: string) => `homibook.ledger.${baseUrl}.${account || 'default'}`;

const EMPTY_LEDGER: Ledger = { id: '', name: '', icon: '📒', memberCount: 0 };
/** 稳定空数组:切换会话遮罩旧列表时使用,避免每次渲染创建新引用 */
const EMPTY_LEDGERS: Ledger[] = [];

interface LedgerStoreValue {
  ledgers: Ledger[];
  /** 账本列表加载中(首屏 / 切换服务器):页面据此显示 loading,而不是「暂无账本」空态 */
  loading: boolean;
  currentLedger: Ledger;
  switchLedger: (id: string) => void;
  createLedger: (name: string) => Promise<void>;
  /** 重新拉取账本列表并保留当前选择(加入/退出账本后调用) */
  refreshLedgers: () => Promise<void>;
}

const LedgerStoreContext = createContext<LedgerStoreValue | null>(null);

export function LedgerProvider({ children }: { children: ReactNode }) {
  const { isLoggedIn, currentServer, username } = useAuth();
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [loading, setLoading] = useState(false);
  const [currentLedgerId, setCurrentLedgerId] = useState('');
  /**
   * 已加载/正在加载的「服务器+账号」会话标识。
   * 切换到另一个服务器或账号后,上一会话的 ledgers/currentLedgerId 立即不可见,
   * 避免在 effect 清理前的首帧把上一个用户的账本 id 暴露给新用户的页面请求。
   */
  const [loadedSession, setLoadedSession] = useState('');
  const baseUrl = currentServer?.baseUrl ?? '';
  // 启动恢复会话时 apiMe 尚未返回,username 暂为空 —— 不能回退成 'default',
  // 否则会按错误的账号 key 读写账本记忆,并把「最后创建账本」当成默认选择
  const account = username || '';
  const sessionKey = baseUrl && account ? `${baseUrl}|${account}` : '';
  const canLoad = isLoggedIn && !!sessionKey;

  // 供异步回调校验:await 期间会话是否已变化(登出 / 切账号 / 切服务器)
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;

  // 保存当前服务器+账号选中的账本(显式传入 key 归属,避免闭包里拿到过期账号/服务器)
  const saveLedgerId = (id: string, forBaseUrl = baseUrl, forAccount = account) => {
    if (forBaseUrl && forAccount && id) void secureSet(ledgerKey(forBaseUrl, forAccount), id);
    // 后台记账(headless)读不到 React 上下文,额外落一份纯 id 供它使用
    void saveAutoBookBookId(id);
  };

  // 同时注册到统一的账号缓存清理:登出/切账号/换服务器时由 auth 显式调用。
  // 不再只依赖上面那条 effect 的级联 —— records 也靠这一清立即跟着清空(不等 bookId 变化)
  useEffect(
    () =>
      registerAccountCache(() => {
        setLedgers([]);
        setCurrentLedgerId('');
        setLoadedSession('');
        void saveAutoBookBookId('');
      }),
    [],
  );

  // 登录后拉取账本,优先打开该服务器+账号上次使用的账本,否则选第一个
  useEffect(() => {
    if (!canLoad) {
      // 未登录 / 账号信息尚未就绪:清空上一个账号的账本
      setLedgers([]);
      setCurrentLedgerId('');
      setLoadedSession('');
      setLoading(isLoggedIn);
      if (!isLoggedIn) {
        // 后台任务没有账本就不该跑:顺手清掉,避免用旧账号的账本 id 打服务器
        void saveAutoBookBookId('');
      }
      return;
    }
    let cancelled = false;
    const forBaseUrl = baseUrl;
    const forAccount = account;
    const key = ledgerKey(forBaseUrl, forAccount);
    // 服务器切换(或账号变更)时先清空并标记新会话,避免用旧服务器/旧账号的账本 id 发请求
    setLoadedSession(sessionKey);
    setLedgers([]);
    setCurrentLedgerId('');
    setLoading(true);
    fetchBooks()
      .then(async (books) => {
        if (cancelled) return;
        // 空账本也要正常落地(列表为空、无当前账本)
        setLedgers(books);
        if (books.length === 0) {
          setCurrentLedgerId('');
          return;
        }
        const remembered = await secureGet(key).catch(() => null);
        // 等待存储期间可能已登出/切账号/切服务器:过期回调必须丢弃,
        // 否则会用上一个用户的账本 id 覆盖当前选择(表现为总落到最后创建账本)
        if (cancelled) return;
        const rememberedId = remembered && books.some((b) => b.id === remembered) ? remembered : '';
        const finalId = rememberedId || books[0].id;
        setCurrentLedgerId(finalId);
        // 选中后立即保存,切走再切回能恢复该账本
        saveLedgerId(finalId, forBaseUrl, forAccount);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoad, isLoggedIn, baseUrl, account, sessionKey]);

  // 会话切换后的首帧(effect 尚未执行)也不能暴露旧账号/旧服务器的账本列表与 id
  const sessionActive = !!sessionKey && loadedSession === sessionKey;
  const activeLedgers = sessionActive ? ledgers : EMPTY_LEDGERS;
  const activeLedgerId = sessionActive ? currentLedgerId : '';
  // 已登录但会话尚未就绪(启动恢复中)同样视作 loading
  const effectiveLoading = loading || (isLoggedIn && !sessionActive);

  const value = useMemo<LedgerStoreValue>(
    () => ({
      ledgers: activeLedgers,
      loading: effectiveLoading,
      currentLedger: activeLedgers.find((l) => l.id === activeLedgerId) ?? activeLedgers[0] ?? EMPTY_LEDGER,
      switchLedger: (id) => {
        setCurrentLedgerId(id);
        saveLedgerId(id);
      },
      createLedger: async (name) => {
        const captured = sessionKey;
        await createBookApi(name);
        const books = await fetchBooks().catch(() => []);
        if (sessionKeyRef.current !== captured) return;
        if (books.length > 0) {
          setLedgers(books);
          setCurrentLedgerId(books[books.length - 1].id);
          saveLedgerId(books[books.length - 1].id);
        }
      },
      refreshLedgers: async () => {
        const captured = sessionKey;
        const books = await fetchBooks().catch(() => []);
        if (sessionKeyRef.current !== captured) return;
        setLedgers(books);
        if (books.length > 0) {
          const nextId = books.some((b) => b.id === currentLedgerId) ? currentLedgerId : books[0].id;
          setCurrentLedgerId(nextId);
          saveLedgerId(nextId);
        } else {
          setCurrentLedgerId('');
        }
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ledgers, loading, currentLedgerId, baseUrl, account, sessionActive, effectiveLoading, sessionKey],
  );

  return <LedgerStoreContext.Provider value={value}>{children}</LedgerStoreContext.Provider>;
}

export function useLedgerStore() {
  const ctx = useContext(LedgerStoreContext);
  if (!ctx) throw new Error('useLedgerStore must be used within LedgerProvider');
  return ctx;
}
