import * as Font from 'expo-font';
import { http, resolveRemoteUrl } from './http';
import type { CustomMobileThemeDef } from '@/theme/palettes';

/** 后端自定义主题条目（移动端只消费 mobile 定义） */
export interface MobileThemeItem {
  id: string;
  ownerId: string | null;
  scope: 'global' | 'personal';
  web?: unknown;
  mobile?: CustomMobileThemeDef;
  createdAt: string;
  updatedAt: string;
}

/** 拉取当前用户可见的自定义主题（全局 + 个人；未登录时只返回全局主题） */
export async function fetchThemes(): Promise<MobileThemeItem[]> {
  const res = await http.get<{ themes: MobileThemeItem[] }>('/api/themes', { timeoutMs: 8000 });
  return res.themes ?? [];
}

/** 把主题素材相对路径解析成可加载的绝对 URL */
function assetUrl(themeId: string, rel: string): string {
  const path = rel.replace(/^assets\//, '');
  return resolveRemoteUrl(`/api/themes/${encodeURIComponent(themeId)}/assets/${path}`);
}

const FONT_FILE_RE = /\.(woff2?|ttf|otf)$/i;

/** 解析 mobile 定义：素材路径转绝对 URL，字体文件路径动态加载并替换为生成字体名 */
async function resolveMobileDef(item: MobileThemeItem): Promise<CustomMobileThemeDef | null> {
  const def = item.mobile;
  if (!def) return null;
  const next: CustomMobileThemeDef = { ...def };

  if (def.decor) {
    const decor = { ...def.decor };
    if (typeof decor.backgroundImage === 'string' && decor.backgroundImage && !/^https?:\/\//i.test(decor.backgroundImage)) {
      decor.backgroundImage = assetUrl(item.id, decor.backgroundImage);
    }
    if (typeof decor.cardImage === 'string' && decor.cardImage && !/^https?:\/\//i.test(decor.cardImage)) {
      decor.cardImage = assetUrl(item.id, decor.cardImage);
    }
    next.decor = decor;
  }

  if (def.slots) {
    const s = def.slots;
    const resolve = (p?: string) => (p && !/^https?:\/\//i.test(p) ? assetUrl(item.id, p) : p);
    const resolveMap = (map?: Record<string, string>) =>
      map ? Object.fromEntries(Object.entries(map).map(([k, v]) => [k, resolve(v)!])) : undefined;
    next.slots = {
      ...(s.homeHero ? { homeHero: resolve(s.homeHero) } : {}),
      ...(s.homeBannerText ? { homeBannerText: s.homeBannerText } : {}),
      ...(s.emptyState ? { emptyState: resolve(s.emptyState) } : {}),
      ...(s.categoryIcons ? { categoryIcons: resolveMap(s.categoryIcons) } : {}),
      ...(s.iconSet ? { iconSet: resolveMap(s.iconSet) } : {}),
      ...(s.statCardColors ? { statCardColors: s.statCardColors } : {}),
      ...(s.cardIllustrations ? { cardIllustrations: resolveMap(s.cardIllustrations) } : {}),
      ...(s.headerBanner ? { headerBanner: resolve(s.headerBanner) } : {}),
      ...(s.decorations ? { decorations: s.decorations.map((d) => ({ ...d, image: resolve(d.image)! })) } : {}),
      ...(s.tabBar ? { tabBar: s.tabBar } : {}),
    };
  }

  if (def.fonts) {
    const fonts: Record<string, string> = { ...def.fonts };
    for (const [key, value] of Object.entries(fonts)) {
      if (!FONT_FILE_RE.test(value)) continue;
      const family = `HBTheme_${item.id.replace(/[^a-zA-Z0-9]/g, '_')}_${key}`;
      try {
        await Font.loadAsync({ [family]: { uri: assetUrl(item.id, value) } });
        fonts[key] = family;
      } catch {
        // 字体下载/加载失败时保持原值，回退系统字体
      }
    }
    next.fonts = fonts;
  }

  return next;
}

/** 拉取并解析出可用的移动端自定义主题定义（供调色板注册表使用） */
export async function fetchMobileThemes(): Promise<Array<{ id: string; def: CustomMobileThemeDef }>> {
  const items = await fetchThemes();
  const out: Array<{ id: string; def: CustomMobileThemeDef }> = [];
  for (const item of items) {
    const def = await resolveMobileDef(item);
    if (def) out.push({ id: item.id, def });
  }
  return out;
}
