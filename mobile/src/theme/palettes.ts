// 移动端多主题调色板 —— 与网页端 frontend/src/themes/index.ts 同源
// 颜色一律 hsl() 字符串(RN 原生支持),token 取自网页端 HSL 变量,保证两端主题长期同步。
// 注意:RN 文字颜色取自 colors.foreground,因此深底主题(如 telegram)的 card 必须为深面,
// 不能像网页端那样用浅色纸卡(否则卡内浅字不可读)——此类差异已逐主题注明。

export type BuiltinPaletteId = 'light' | 'dark' | 'craft' | 'telegram' | 'botanical' | 'candy' | 'mondrian' | 'rococo' | 'washi' | 'noir' | 'frost' | 'frost-dark';
/** 主题 id 可能是内置主题，也可能是后端下发的自定义移动端主题 id */
export type PaletteId = string;
export type ThemeId = string;

export interface ThemeColors {
  background: string;      // 页面底
  card: string;            // 卡片面
  elevated: string;        // 浮层/输入框面
  foreground: string;      // 正文
  muted: string;           // 次要面
  mutedForeground: string; // 次要文字
  border: string;          // 边线
  hairline: string;        // 发丝线
  primary: string;         // 主操作
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  accent: string;          // 点缀
  accentForeground: string;
  destructive: string;
  ring: string;            // 聚焦环
  income: string;          // 收入绿(色相跨主题不变,仅调明度)
  expense: string;         // 支出红
  transfer: string;        // 转账蓝
  /** 预警琥珀(接近上限/待处理),明度随主题调和 */
  warning: string;
  white: string;
  /** 图表 6 色板 */
  chart: string[];
  /** 品牌渐变(首页总览卡/主按钮) */
  gradient: [string, string, string];
}

export interface ThemeRadius {
  card: number;
  input: number;
  button: number;   // 999 = pill
  sheet: number;    // 底部弹窗顶角
}

export interface ThemeFonts {
  regular?: string;
  medium?: string;
  bold?: string;
  /** 标题展示字(如 mondrian 的 Bebas Neue) */
  display?: string;
  /** 金额/数字专用(等宽或展示字) */
  numeric?: string;
}

/** 卡片质感策略 */
export interface ThemeCardStyle {
  borderWidth: number;
  /** soft=柔和投影 tinted=彩色投影 none=无阴影(配合实线边框) hard=硬偏移影(方角复古主题) */
  shadow: 'soft' | 'tinted' | 'none' | 'hard';
  /** 内描边宽度（0 表示无）：实现双层像素边框 */
  innerBorderWidth?: number;
  /** 内描边颜色（缺省用 border 色） */
  innerBorderColor?: string;
}

/** 侧边栏专属色组(对齐 web 端 --sidebar-* 变量,让特色主题的 chrome 与内容区拉开层次) */
export interface ThemeSidebarColors {
  background: string;        // web --sidebar-background
  foreground: string;        // web --sidebar-foreground
  primary: string;           // 激活项/Logo → web --sidebar-primary
  primaryForeground: string; // web --sidebar-primary-foreground
  accent: string;            // 用户卡/次级面 → web --sidebar-accent
  accentForeground: string;  // web --sidebar-accent-foreground
  border: string;            // web --sidebar-border
}

/** 记一笔 FAB 主题样式(按主题差异化按钮形态) */
export interface ThemeFab {
  /** 是否叠加品牌渐变(false 用纯 primary 底色) */
  gradient: boolean;
  borderWidth: number;
  /** 边框色;null = 底栏色(sidebar.background),形成嵌入底栏的开口 */
  borderColor: string | null;
  /** glow=品牌色光晕投影 hard=硬偏移影 */
  shadow: 'glow' | 'hard';
  /** 主题专属图片(如糖果铺的糖果罐);设置后优先于渐变/纯色渲染,且不再叠加 Plus 图标 */
  image?: number;
  /** 图片模式下的按钮底色(浅色图片需要衬托时用);缺省透明 */
  backgroundColor?: string;
}

/** 主题装饰声明(数据层,渲染见 decor.tsx) */
export interface ThemeDecor {
  /** 页面背景纹理类型 */
  backdrop: 'none' | 'ledger' | 'scanlines' | 'fiber' | 'grid' | 'lace' | 'washi' | 'gold' | 'aurora';
  /** 抽屉遮罩 rgb 三元组(如 '0,0,0') */
  scrim: string;
  /** 整屏背景图:声明后替代程序化底纹(仍会压一层底色保证可读);自定义主题支持远程 { uri } */
  backgroundImage?: number | { uri: string };
  /** 卡片纹理图:铺在卡面之上,低透明度;自定义主题支持远程 { uri } */
  cardImage?: number | { uri: string };
  /** 可平铺的纹样图(冰裂纹/回纹等),叠在整屏背景之上 */
  patternImage?: number;
  /** 背景底色纱不透明度,默认浅色 0.4 / 深色 0.6 */
  backgroundScrim?: number;
  /** 卡片纹理不透明度,默认 0.55 */
  cardImageOpacity?: number;
  /** 外框(侧栏/顶底栏/弹窗)纹理不透明度;深色外框主题可下调以保留原色 */
  chromeCardImageOpacity?: number;
  /** 平铺纹样不透明度,默认浅色 0.1 / 深色 0.14 */
  patternOpacity?: number;
}

export type ThemeDecorationPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'top-center';

export type ThemeMotionName = 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle';

export interface ThemeMotion {
  animation: ThemeMotionName;
  duration?: number;
  delay?: number;
}

export interface ThemeDecoration {
  image: number | { uri: string };
  position: ThemeDecorationPosition;
  offsetX?: number;
  offsetY?: number;
  size?: number;
  opacity?: number;
  animation?: ThemeMotionName;
  duration?: number;
  delay?: number;
}

export interface ThemeStatCardColors {
  income?: string;
  expense?: string;
  net?: string;
  accounts?: string;
  foreground?: string;
  mutedForeground?: string;
}

/** 主题插槽：首页主视觉/气泡文案/空状态插画/分类与功能图标/语义卡片配色/卡片插画/横幅与装饰 */
export interface ThemeTabColor {
  background?: string;
  activeBackground?: string;
  foreground?: string;
  activeForeground?: string;
  border?: string;
  activeBorder?: string;
}

export interface ThemeTabBar {
  variant?: 'default' | 'separated';
  barBackground?: string;
  buttonBackground?: string;
  activeBackground?: string;
  border?: string;
  activeBorder?: string;
  foreground?: string;
  activeForeground?: string;
  radius?: number;
  fabBackground?: string;
  fabBorder?: string;
  fabForeground?: string;
  tabColors?: Record<string, ThemeTabColor>;
}

export interface ThemeSlots {
  homeHero?: number | { uri: string };
  homeBannerText?: string;
  emptyState?: number | { uri: string };
  categoryIcons?: Record<string, number | { uri: string }>;
  iconSet?: Record<string, number | { uri: string }>;
  statCardColors?: ThemeStatCardColors;
  cardIllustrations?: Record<string, number | { uri: string }>;
  headerBanner?: number | { uri: string };
  decorations?: ThemeDecoration[];
  tabBar?: ThemeTabBar;
  motions?: {
    hero?: ThemeMotion;
    banner?: ThemeMotion;
    empty?: ThemeMotion;
    cardArt?: ThemeMotion;
  };
}

export interface Palette {
  id: PaletteId;
  name: string;
  description: string;
  mode: 'light' | 'dark';
  colors: ThemeColors;
  radius: ThemeRadius;
  fonts: ThemeFonts;
  cardStyle: ThemeCardStyle;
  /** 侧边栏专属色组;未声明的主题由 getPalette 派生回退值(与卡片同面) */
  sidebar?: ThemeSidebarColors;
  /** 记一笔 FAB 样式;未声明的主题由 getPalette 派生回退值(渐变 pill) */
  fab?: ThemeFab;
  /** 装饰声明 */
  decor: ThemeDecor;
  /** 毛玻璃主题:卡片/弹窗/外壳改用半透明填充 + 纵向高光 + 白描边(见 theme/glass.tsx) */
  glass?: boolean;
  /** 主题插槽（图片已由 services/themes 解析为远程 { uri }） */
  slots?: ThemeSlots;
}

const hsl = (h: number, s: number, l: number) => `hsl(${h}, ${s}%, ${l}%)`;

// ==================== 浅色(系统默认) ====================
const light: Palette = {
  id: 'light',
  name: '浅色',
  description: '干净清爽的浅色主题',
  mode: 'light',
  colors: {
    background: hsl(210, 40, 96),
    card: hsl(0, 0, 100),
    elevated: hsl(210, 40, 96),
    foreground: hsl(222.2, 47, 11),
    muted: hsl(210, 40, 96),
    mutedForeground: hsl(215, 16, 47),
    border: hsl(214, 32, 91),
    hairline: hsl(210, 40, 96),
    primary: hsl(24, 95, 53),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(210, 40, 96),
    secondaryForeground: hsl(222.2, 47, 11),
    accent: hsl(24, 95, 53),
    accentForeground: hsl(0, 0, 100),
    destructive: hsl(0, 72, 51),
    ring: hsl(24, 95, 53),
    income: hsl(142, 71, 45),
    expense: hsl(0, 72, 51),
    transfer: hsl(217, 91, 60),
    warning: hsl(32, 95, 52),
    white: '#ffffff',
    chart: [hsl(24, 95, 53), hsl(142, 71, 45), hsl(217, 91, 60), hsl(45, 93, 47), hsl(330, 81, 60), hsl(262, 83, 58)],
    gradient: [hsl(32, 95, 58), hsl(24, 95, 53), hsl(17, 88, 45)],
  },
  radius: { card: 20, input: 14, button: 999, sheet: 24 },
  fonts: {},
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  decor: { backdrop: 'none', scrim: '0,0,0' },
};

// ==================== 深色(系统默认) ====================
const dark: Palette = {
  id: 'dark',
  name: '深色',
  description: '深色背景配橙色强调',
  mode: 'dark',
  colors: {
    background: hsl(222.2, 47, 11),
    card: hsl(217, 33, 17),
    elevated: hsl(217, 19, 27),
    foreground: hsl(210, 40, 98),
    muted: hsl(217, 19, 27),
    mutedForeground: hsl(215, 20, 65),
    border: hsl(217, 19, 27),
    hairline: hsl(217, 25, 22),
    primary: hsl(24, 95, 53),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(217, 19, 27),
    secondaryForeground: hsl(210, 40, 98),
    accent: hsl(24, 95, 53),
    accentForeground: hsl(0, 0, 100),
    destructive: hsl(0, 72, 51),
    ring: hsl(24, 95, 53),
    income: hsl(142, 69, 58),
    expense: hsl(0, 84, 60),
    transfer: hsl(213, 94, 68),
    warning: hsl(32, 92, 58),
    white: '#ffffff',
    chart: [hsl(24, 95, 53), hsl(142, 69, 58), hsl(213, 94, 68), hsl(45, 93, 55), hsl(330, 81, 65), hsl(262, 83, 68)],
    gradient: [hsl(32, 95, 58), hsl(24, 95, 53), hsl(17, 88, 45)],
  },
  radius: { card: 20, input: 14, button: 999, sheet: 24 },
  fonts: {},
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  decor: { backdrop: 'none', scrim: '0,0,0' },
};

// ==================== 手工记账本 ====================
// 牛皮纸 + 赭石 + 衬线;卡片边框加重模拟票据,圆角略减
const craft: Palette = {
  id: 'craft',
  name: '手工记账本',
  description: '牛皮纸、橡皮章、手写票据',
  mode: 'light',
  colors: {
    background: hsl(42, 38, 94),
    card: hsl(42, 30, 98),
    elevated: hsl(42, 18, 90),
    foreground: hsl(215, 28, 20),
    muted: hsl(42, 12, 85),
    mutedForeground: hsl(215, 12, 48),
    border: hsl(215, 12, 65),
    hairline: hsl(42, 18, 88),
    primary: hsl(15, 50, 44),
    primaryForeground: hsl(42, 35, 96),
    secondary: hsl(42, 18, 88),
    secondaryForeground: hsl(215, 28, 22),
    accent: hsl(212, 28, 38),
    accentForeground: hsl(42, 35, 96),
    destructive: hsl(0, 60, 48),
    ring: hsl(15, 50, 44),
    income: hsl(120, 25, 36),
    expense: hsl(0, 60, 48),
    transfer: hsl(212, 28, 38),
    warning: hsl(32, 62, 44),
    white: '#ffffff',
    chart: ['#c67a4b', '#4a7c9a', '#d4a574', '#9a6b4e', '#c44e3a', '#5c8a7a', '#e0b878', '#8b5e4b', '#4a7c8c', '#b84a3c'],
    gradient: [hsl(15, 55, 48), hsl(15, 50, 44), hsl(15, 46, 36)],
  },
  radius: { card: 16, input: 10, button: 999, sheet: 20 },
  fonts: {
    regular: 'CrimsonText_400Regular',
    medium: 'CrimsonText_600SemiBold',
    bold: 'CrimsonText_700Bold',
    numeric: 'CrimsonText_600SemiBold',
  },
  cardStyle: { borderWidth: 1.5, shadow: 'soft' },
  // 蓝墨水布面侧边栏(对齐 web craft --sidebar-*),与牛皮纸内容区拉开层次
  sidebar: {
    background: hsl(212, 25, 26),
    foreground: hsl(42, 28, 90),
    primary: hsl(15, 55, 48),
    primaryForeground: hsl(42, 35, 96),
    accent: hsl(212, 20, 30),
    accentForeground: hsl(42, 28, 90),
    border: hsl(212, 18, 20),
  },
  // 赭石渐变 + 米白票据描边
  fab: { gradient: true, borderWidth: 2, borderColor: hsl(42, 35, 96), shadow: 'glow' },
  decor: {
    backdrop: 'ledger',
    scrim: '0,0,0',
    // 牛皮纸背景 + 卡片材质 + 票据印章纹样
    backgroundImage: require('../../assets/images/themes/craft/bg-craft.jpg'),
    backgroundScrim: 0.6,
    cardImage: require('../../assets/images/themes/craft/card-craft.jpg'),
    cardImageOpacity: 0.42,
    chromeCardImageOpacity: 0.12,
    patternImage: require('../../assets/images/themes/craft/pattern-craft-sm.jpg'),
    patternOpacity: 0.05,
  },
};

// ==================== 旧式电报机 ====================
// CRT 绿屏终端:色相归一到 120,底色更深、荧光更亮,层次拉开(侧边栏比内容区再深一档);
// 方角 + 硬偏移影 + 扫描线纹理;金额等宽是主题本色
const telegram: Palette = {
  id: 'telegram',
  name: '旧式电报机',
  description: 'CRT 绿屏终端、荧光字符、点阵打印纸',
  mode: 'dark',
  colors: {
    background: hsl(120, 12, 8),
    card: hsl(120, 10, 14),
    elevated: hsl(120, 10, 18),
    foreground: hsl(120, 45, 78),
    muted: hsl(120, 8, 14),
    mutedForeground: hsl(120, 25, 58),
    border: hsl(120, 15, 32),
    hairline: hsl(120, 12, 22),
    primary: hsl(120, 45, 42),
    primaryForeground: hsl(120, 45, 92),
    secondary: hsl(120, 8, 16),
    secondaryForeground: hsl(120, 45, 78),
    accent: hsl(6, 70, 56),
    accentForeground: hsl(0, 0, 95),
    destructive: hsl(6, 70, 50),
    ring: hsl(120, 45, 45),
    income: hsl(120, 55, 55),
    expense: hsl(6, 70, 56),
    transfer: hsl(190, 65, 55),
    warning: hsl(45, 88, 56),
    white: '#ffffff',
    chart: ['#3b9b3b', '#5cb85c', '#d94a3a', '#c4a44a', '#1a8a3a', '#6b8b5a', '#e0c878', '#4a8a4a', '#f0d060', '#8b7355'],
    gradient: [hsl(120, 45, 36), hsl(120, 42, 28), hsl(120, 38, 20)],
  },
  radius: { card: 4, input: 2, button: 2, sheet: 8 },
  fonts: {
    regular: 'JetBrainsMono_400Regular',
    medium: 'JetBrainsMono_500Medium',
    bold: 'JetBrainsMono_700Bold',
    numeric: 'JetBrainsMono_400Regular',
  },
  cardStyle: { borderWidth: 1.5, shadow: 'hard' },
  sidebar: {
    background: hsl(120, 14, 6),
    foreground: hsl(120, 42, 62),
    primary: hsl(120, 45, 48),
    primaryForeground: hsl(120, 45, 92),
    accent: hsl(120, 14, 12),
    accentForeground: hsl(120, 42, 62),
    border: hsl(120, 14, 16),
  },
  // CRT 荧光按键:纯色底 + 荧光绿描边 + 硬偏移影
  fab: { gradient: false, borderWidth: 2, borderColor: hsl(120, 45, 60), shadow: 'hard' },
  decor: {
    backdrop: 'scanlines',
    scrim: '0,0,0',
    // CRT 纹理背景 + 玻璃卡片 + 绿色点阵纹样
    backgroundImage: require('../../assets/images/themes/telegram/bg-telegram.jpg'),
    backgroundScrim: 0.55,
    cardImage: require('../../assets/images/themes/telegram/card-telegram.jpg'),
    cardImageOpacity: 0.5,
    patternImage: require('../../assets/images/themes/telegram/pattern-telegram-sm.jpg'),
    patternOpacity: 0.04,
  },
};

// ==================== 植物记账簿 ====================
// 浅苔白底 + 白卡片 + 嫩芽绿 + 珊瑚点缀;大圆角 + 柔和投影,清爽简洁
const botanical: Palette = {
  id: 'botanical',
  name: '植物记账簿',
  description: '浅苔白、白卡片、嫩芽绿、珊瑚点缀',
  mode: 'light',
  colors: {
    background: hsl(90, 25, 97),
    card: hsl(0, 0, 100),
    elevated: hsl(100, 20, 96),
    foreground: hsl(150, 12, 16),
    muted: hsl(100, 20, 95),
    mutedForeground: hsl(150, 6, 44),
    border: hsl(110, 14, 89),
    hairline: hsl(110, 14, 93),
    primary: hsl(146, 48, 38),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(100, 22, 94),
    secondaryForeground: hsl(150, 12, 18),
    accent: hsl(12, 70, 60),
    accentForeground: hsl(0, 0, 100),
    destructive: hsl(2, 65, 52),
    ring: hsl(146, 48, 38),
    income: hsl(146, 45, 36),
    expense: hsl(2, 65, 52),
    transfer: hsl(205, 60, 48),
    warning: hsl(38, 88, 50),
    white: '#ffffff',
    chart: ['#2f9e63', '#e77a5f', '#4a90c2', '#e0a93b', '#3aa39b', '#8a9a6b'],
    gradient: [hsl(150, 45, 40), hsl(146, 48, 34), hsl(140, 42, 28)],
  },
  radius: { card: 18, input: 12, button: 999, sheet: 22 },
  fonts: {},
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  sidebar: {
    background: hsl(110, 28, 95),
    foreground: hsl(150, 14, 24),
    primary: hsl(146, 48, 38),
    primaryForeground: hsl(0, 0, 100),
    accent: hsl(110, 24, 90),
    accentForeground: hsl(150, 14, 24),
    border: hsl(110, 15, 87),
  },
  // 嫩芽绿渐变 + 柔和光晕
  fab: { gradient: true, borderWidth: 0, borderColor: null, shadow: 'glow' },
  decor: {
    backdrop: 'none',
    scrim: '0,0,0',
    // 浅苔纸背景 + 中性纸颗粒卡片 + 淡苔绿颗粒
    backgroundImage: require('../../assets/images/themes/botanical/bg-botanical.jpg'),
    backgroundScrim: 0.55,
    cardImage: require('../../assets/images/themes/botanical/card-botanical.jpg'),
    cardImageOpacity: 0.8,
    chromeCardImageOpacity: 0.45,
    patternImage: require('../../assets/images/themes/botanical/grain-botanical-sm.jpg'),
    patternOpacity: 0.14,
  },
};

// ==================== 糖果铺 ====================
// 奶油底 + 草莓粉 + 圆体;大圆角 + 淡彩阴影
// FAB 使用糖果罐图片(logo/糖果罐.png → assets/images/fab-candy.png)
const candy: Palette = {
  id: 'candy',
  name: '糖果铺',
  description: '玻璃罐、草莓硬糖粉、奶油色',
  mode: 'light',
  colors: {
    background: hsl(39, 88, 97),
    card: hsl(0, 0, 100),
    elevated: hsl(39, 50, 94),
    foreground: hsl(289, 14, 22),
    muted: hsl(39, 40, 94),
    mutedForeground: hsl(283, 9, 40),
    border: hsl(160, 38, 80),
    hairline: hsl(39, 40, 96),
    primary: hsl(0, 77, 74),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(160, 38, 75),
    secondaryForeground: hsl(289, 14, 22),
    accent: hsl(45, 86, 72),
    accentForeground: hsl(289, 14, 22),
    destructive: hsl(0, 65, 55),
    ring: hsl(0, 77, 74),
    income: hsl(160, 50, 38),
    expense: hsl(0, 77, 62),
    transfer: hsl(200, 70, 55),
    warning: hsl(45, 88, 62),
    white: '#ffffff',
    chart: ['#f4a0b8', '#7dd8c5', '#f5d060', '#c4a0e8', '#f09878', '#68c8e8', '#f0b0c8', '#8ad8b8', '#f8d878', '#b8a0e0'],
    gradient: [hsl(0, 80, 78), hsl(0, 77, 74), hsl(350, 75, 68)],
  },
  radius: { card: 18, input: 14, button: 999, sheet: 24 },
  fonts: {
    regular: 'Fredoka_400Regular',
    medium: 'Fredoka_500Medium',
    bold: 'Fredoka_600SemiBold',
    numeric: 'Fredoka_500Medium',
  },
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  // 糖果罐图片按钮:白底圆 + 草莓粉描边衬托浅色罐身(渲染时隐藏 Plus 图标)
  fab: { gradient: false, borderWidth: 3, borderColor: hsl(0, 77, 74), shadow: 'glow', image: require('../../assets/images/fab-candy.png'), backgroundColor: hsl(0, 0, 100) },
  // 奶白纸 + 极淡糖粒,只增强质感
  decor: {
    backdrop: 'none',
    scrim: '0,0,0',
    // 糖果柔光背景 + 糖纸卡片
    backgroundImage: require('../../assets/images/themes/candy/bg-candy.jpg'),
    backgroundScrim: 0.6,
    cardImage: require('../../assets/images/themes/candy/card-candy.jpg'),
    cardImageOpacity: 0.5,
    chromeCardImageOpacity: 0.2,
  },
};

// ==================== 原色构成(蒙德里安) ====================
// 原色块 + 黑线分割;无阴影 + 2px 实线边框 + 方角
const mondrian: Palette = {
  id: 'mondrian',
  name: '原色构成',
  description: '蒙德里安几何抽象、红黄蓝原色块',
  mode: 'light',
  colors: {
    background: hsl(0, 0, 96),
    card: hsl(0, 0, 100),
    elevated: hsl(0, 0, 90),
    foreground: hsl(0, 0, 10),
    muted: hsl(0, 0, 88),
    mutedForeground: hsl(0, 0, 40),
    border: hsl(0, 0, 10),
    hairline: hsl(0, 0, 85),
    primary: hsl(355, 78, 56),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(0, 0, 92),
    secondaryForeground: hsl(0, 0, 10),
    accent: hsl(203, 100, 36),
    accentForeground: hsl(0, 0, 100),
    destructive: hsl(355, 78, 56),
    ring: hsl(203, 100, 36),
    income: hsl(130, 65, 32),
    expense: hsl(355, 78, 56),
    transfer: hsl(203, 100, 36),
    warning: hsl(45, 95, 52),
    white: '#ffffff',
    chart: ['#e63946', '#0077b6', '#ffd60a', '#1a1a1a', '#c1121f', '#023e8a', '#e6be0a', '#8d99ae', '#d90429', '#457b9d'],
    gradient: [hsl(355, 78, 56), hsl(45, 95, 55), hsl(203, 100, 36)],
  },
  radius: { card: 4, input: 4, button: 4, sheet: 8 },
  fonts: {
    display: 'BebasNeue_400Regular',
    regular: 'DMSans_400Regular',
    medium: 'DMSans_500Medium',
    bold: 'DMSans_700Bold',
    numeric: 'DMSans_700Bold',
  },
  cardStyle: { borderWidth: 2, shadow: 'none' },
  // 纯白面板 + 黑线(对齐 web mondrian --sidebar-*),面板右缘 3px 黑边由 border 承担
  sidebar: {
    background: hsl(0, 0, 100),
    foreground: hsl(0, 0, 10),
    primary: hsl(355, 78, 56),
    primaryForeground: hsl(0, 0, 100),
    accent: hsl(0, 0, 92),
    accentForeground: hsl(0, 0, 10),
    border: hsl(0, 0, 10),
  },
  // 蒙德里安原色块:纯红 + 粗黑描边 + 黑硬偏移影,零渐变
  fab: { gradient: false, borderWidth: 3, borderColor: hsl(0, 0, 10), shadow: 'hard' },
  // 白纸 + 极淡 24px 方格
  decor: {
    backdrop: 'grid',
    scrim: '0,0,0',
    // 方格纸背景 + 白纸方格卡片
    backgroundImage: require('../../assets/images/themes/mondrian/bg-mondrian.jpg'),
    backgroundScrim: 0.55,
    cardImage: require('../../assets/images/themes/mondrian/card-mondrian.jpg'),
    cardImageOpacity: 0.55,
    chromeCardImageOpacity: 0.3,
  },
};

// ==================== 蕾丝洛可可 ====================
// 象牙奶油纸 + 藕粉主色 + 香槟金细线;圆角克制,卡片用玫瑰色柔影(tinted),
// 侧边栏藕紫丝绒配金色激活色(对齐 web rococo --sidebar-*),底纹为金点网 + 双角光晕
const rococo: Palette = {
  id: 'rococo',
  name: '蕾丝洛可可',
  description: '象牙奶油纸、香槟金线、藕粉缎带',
  mode: 'light',
  colors: {
    background: hsl(38, 42, 96),
    card: hsl(40, 56, 99),
    elevated: hsl(38, 30, 95),
    foreground: hsl(330, 12, 21),
    muted: hsl(36, 26, 91),
    mutedForeground: hsl(330, 8, 44),
    border: hsl(36, 26, 83),
    hairline: hsl(38, 45, 88),
    primary: hsl(344, 42, 55),
    primaryForeground: hsl(40, 56, 98),
    secondary: hsl(36, 32, 91),
    secondaryForeground: hsl(330, 12, 23),
    accent: hsl(38, 46, 63),
    accentForeground: hsl(330, 14, 16),
    destructive: hsl(0, 52, 48),
    ring: hsl(344, 42, 55),
    income: hsl(150, 30, 40),
    expense: hsl(352, 45, 48),
    transfer: hsl(212, 32, 44),
    warning: hsl(38, 55, 55),
    white: '#ffffff',
    chart: ['#c97b8f', '#c9a227', '#8a6a8f', '#7c9a7e', '#b5495b', '#d8b48a', '#6b7f9e', '#a86a7a', '#c98f4a', '#8f7f9f'],
    gradient: [hsl(345, 55, 67), hsl(344, 46, 55), hsl(342, 44, 49)],
  },
  radius: { card: 14, input: 10, button: 999, sheet: 22 },
  fonts: {
    regular: 'CormorantGaramond_400Regular',
    medium: 'CormorantGaramond_500Medium',
    bold: 'CormorantGaramond_600SemiBold',
    display: 'CormorantGaramond_600SemiBold',
    numeric: 'CormorantGaramond_600SemiBold',
  },
  cardStyle: { borderWidth: 1, shadow: 'tinted' },
  // 藕紫丝绒侧栏 + 香槟金激活色
  sidebar: {
    background: hsl(332, 16, 23),
    foreground: hsl(40, 42, 91),
    primary: hsl(38, 50, 64),
    primaryForeground: hsl(332, 16, 14),
    accent: hsl(332, 14, 29),
    accentForeground: hsl(40, 42, 91),
    border: hsl(332, 14, 34),
  },
  // 藕粉缎带渐变 + 底栏同色开口(与浅色默认 FAB 形态一致)
  fab: { gradient: true, borderWidth: 3, borderColor: null, shadow: 'glow' },
  // 象牙纸 + 香槟金屑
  decor: {
    backdrop: 'lace',
    scrim: '20,12,18',
    // 象牙纸背景 + 金屑卡片
    backgroundImage: require('../../assets/images/themes/rococo/bg-rococo.jpg'),
    backgroundScrim: 0.55,
    cardImage: require('../../assets/images/themes/rococo/card-rococo.jpg'),
    cardImageOpacity: 0.5,
    chromeCardImageOpacity: 0.12,
  },
};

// ==================== 茶室 ====================
// 宣纸米底 + 朱印红主色 + 茶绿点缀;方角克制(卡片 10 / 按钮 6),侧边栏墨绿配朱色,
// 底纹为冰裂纹与纸纤维(中式茶室:竹帘、月洞窗、紫砂器与篆印气质)
const washi: Palette = {
  id: 'washi',
  name: '茶室',
  description: '宣纸、冰裂纹、朱印红、茶绿',
  mode: 'light',
  colors: {
    background: hsl(40, 28, 93),
    card: hsl(40, 34, 97),
    elevated: hsl(40, 22, 90),
    foreground: hsl(25, 14, 19),
    muted: hsl(40, 18, 87),
    mutedForeground: hsl(25, 8, 43),
    border: hsl(30, 16, 73),
    hairline: hsl(40, 22, 88),
    primary: hsl(6, 58, 47),
    primaryForeground: hsl(40, 40, 97),
    secondary: hsl(40, 22, 87),
    secondaryForeground: hsl(25, 14, 21),
    accent: hsl(100, 20, 35),
    accentForeground: hsl(40, 40, 97),
    destructive: hsl(0, 55, 44),
    ring: hsl(6, 58, 47),
    income: hsl(150, 28, 36),
    expense: hsl(358, 46, 46),
    transfer: hsl(210, 26, 42),
    warning: hsl(38, 58, 48),
    white: '#ffffff',
    chart: ['#b8382e', '#4a6b4f', '#2f3a32', '#c9a06a', '#7a8f6a', '#8c3a2f', '#d9c9a8', '#556b6b', '#a8622f', '#6b7f7a'],
    gradient: [hsl(6, 62, 54), hsl(6, 55, 46), hsl(6, 50, 40)],
  },
  radius: { card: 10, input: 8, button: 6, sheet: 16 },
  fonts: {
    // 中文交回系统字,只有金额走衬线,宣纸账簿里数字是手写体
    numeric: 'CormorantGaramond_600SemiBold',
  },
  cardStyle: { borderWidth: 1.5, shadow: 'soft' },
  // 墨绿侧栏 + 朱印激活色
  sidebar: {
    background: hsl(160, 12, 19),
    foreground: hsl(40, 28, 88),
    primary: hsl(6, 55, 52),
    primaryForeground: hsl(40, 40, 97),
    accent: hsl(160, 10, 25),
    accentForeground: hsl(40, 28, 88),
    border: hsl(6, 32, 30),
  },
  // 朱红渐变 + 底栏同色开口(印章压在底栏上)
  fab: { gradient: true, borderWidth: 3, borderColor: null, shadow: 'glow' },
  decor: {
    backdrop: 'washi',
    scrim: '12,20,16',
    // 宣纸背景 + 宣纸卡片 + 极淡冰裂纹
    backgroundImage: require('../../assets/images/themes/washi/bg-washi.jpg'),
    backgroundScrim: 0.55,
    cardImage: require('../../assets/images/themes/washi/paper-tile.jpg'),
    patternImage: require('../../assets/images/themes/washi/ice-crackle-tile-sm.jpg'),
    patternOpacity: 0.05,
  },
};

// ==================== 黑金账簿 ====================
// 墨黑漆面 + 金丝描边 + 金箔渐变;正文用系统字(深色下更清爽),标题与金额走衬线,
// 侧边栏比内容区再深一档(对齐 web noir --sidebar-*)
const noir: Palette = {
  id: 'noir',
  name: '黑金账簿',
  description: '墨黑漆面、金丝描边、金箔渐变',
  mode: 'dark',
  colors: {
    background: hsl(220, 9, 8),
    card: hsl(220, 8, 12),
    elevated: hsl(220, 6, 15),
    foreground: hsl(40, 18, 88),
    muted: hsl(220, 6, 15),
    mutedForeground: hsl(40, 9, 60),
    border: hsl(40, 10, 26),
    hairline: hsl(40, 8, 20),
    primary: hsl(38, 50, 55),
    primaryForeground: hsl(220, 12, 8),
    secondary: hsl(220, 6, 17),
    secondaryForeground: hsl(40, 18, 88),
    accent: hsl(38, 38, 44),
    accentForeground: hsl(220, 12, 8),
    destructive: hsl(0, 55, 48),
    ring: hsl(38, 50, 58),
    income: hsl(150, 32, 50),
    expense: hsl(0, 52, 58),
    transfer: hsl(210, 45, 62),
    warning: hsl(38, 52, 55),
    white: '#ffffff',
    chart: ['#c9a227', '#e0c070', '#8f7a3f', '#b08d57', '#6f6144', '#d9c08a', '#9c7b3c', '#7a6a4f', '#e8d9a3', '#a98a4b'],
    gradient: [hsl(40, 58, 64), hsl(36, 50, 50), hsl(34, 46, 44)],
  },
  radius: { card: 10, input: 8, button: 6, sheet: 20 },
  fonts: {
    display: 'CormorantGaramond_600SemiBold',
    numeric: 'CormorantGaramond_600SemiBold',
  },
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  // 漆面侧栏 + 金色激活色
  sidebar: {
    background: hsl(220, 11, 6),
    foreground: hsl(40, 16, 80),
    primary: hsl(38, 50, 56),
    primaryForeground: hsl(220, 12, 8),
    accent: hsl(220, 8, 12),
    accentForeground: hsl(40, 16, 80),
    border: hsl(40, 8, 20),
  },
  // 金箔渐变 + 底栏同色开口;图标取 primaryForeground(深墨色)压在金面上
  fab: { gradient: true, borderWidth: 3, borderColor: null, shadow: 'glow' },
  decor: {
    backdrop: 'gold',
    scrim: '0,0,0',
    // 黑漆金粉实景 + 漆面卡片纹理 + 暗金回纹
    backgroundImage: require('../../assets/images/themes/noir/bg-lacquer.jpg'),
    cardImage: require('../../assets/images/themes/noir/card-lacquer.jpg'),
    patternImage: require('../../assets/images/themes/noir/meander-tile-sm.jpg'),
    // 背景本身很暗,底色纱只压一点,保住顶部金光
    backgroundScrim: 0.25,
    cardImageOpacity: 0.5,
    patternOpacity: 0.06,
  },
};

// ==================== 霜玻璃(iOS 毛玻璃,浅) ====================
// 五色柔光壁纸 + 半透明玻璃卡面(填充 + 纵向高光 + 白描边);系统蓝主色,胶囊按钮 + 分段控件
const frost: Palette = {
  id: 'frost',
  name: '霜玻璃',
  description: '彩色柔光壁纸、毛玻璃卡片、系统蓝',
  mode: 'light',
  colors: {
    background: hsl(210, 40, 97),
    card: hsl(0, 0, 100),
    elevated: hsl(210, 30, 94),
    foreground: hsl(222, 22, 18),
    muted: hsl(210, 25, 93),
    mutedForeground: hsl(215, 14, 45),
    border: 'hsla(220, 20%, 20%, 0.1)',
    hairline: 'hsla(220, 20%, 20%, 0.07)',
    primary: hsl(211, 100, 50),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(210, 26, 93),
    secondaryForeground: hsl(222, 22, 20),
    accent: hsl(199, 90, 52),
    accentForeground: hsl(0, 0, 100),
    destructive: hsl(0, 72, 51),
    ring: hsl(211, 100, 50),
    income: hsl(142, 71, 45),
    expense: hsl(0, 72, 51),
    transfer: hsl(217, 91, 60),
    warning: hsl(35, 100, 50),
    white: '#ffffff',
    chart: ['#007aff', '#34c759', '#ff9500', '#ff3b30', '#5ac8fa', '#ffcc00', '#ff2d55', '#30b0c7', '#a2845e', '#8e8e93'],
    gradient: [hsl(211, 100, 58), hsl(211, 100, 50), hsl(211, 96, 42)],
  },
  radius: { card: 18, input: 12, button: 999, sheet: 22 },
  fonts: {},
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  // 系统浅灰玻璃栏(保持不透明,避免底栏文字压在滚动内容上)
  sidebar: {
    background: hsl(210, 30, 97),
    foreground: hsl(222, 22, 20),
    primary: hsl(211, 100, 50),
    primaryForeground: hsl(0, 0, 100),
    accent: hsl(210, 26, 94),
    accentForeground: hsl(222, 22, 20),
    border: 'hsla(220, 20%, 20%, 0.08)',
  },
  fab: { gradient: true, borderWidth: 3, borderColor: null, shadow: 'glow' },
  decor: { backdrop: 'aurora', scrim: '10,20,40' },
  glass: true,
};

// ==================== 夜间霜玻璃(深) ====================
const frostDark: Palette = {
  id: 'frost-dark',
  name: '夜间霜玻璃',
  description: '深蓝壁纸、暗色毛玻璃、系统蓝',
  mode: 'dark',
  colors: {
    background: hsl(220, 20, 10),
    card: hsl(220, 16, 16),
    elevated: hsl(220, 14, 20),
    foreground: hsl(210, 20, 96),
    muted: hsl(220, 12, 20),
    mutedForeground: hsl(215, 12, 66),
    border: 'hsla(0, 0%, 100%, 0.1)',
    hairline: 'hsla(0, 0%, 100%, 0.07)',
    primary: hsl(211, 100, 58),
    primaryForeground: hsl(0, 0, 100),
    secondary: hsl(220, 12, 20),
    secondaryForeground: hsl(210, 20, 94),
    accent: hsl(199, 88, 50),
    accentForeground: hsl(0, 0, 100),
    destructive: hsl(0, 65, 52),
    ring: hsl(211, 100, 62),
    income: hsl(142, 60, 52),
    expense: hsl(0, 70, 58),
    transfer: hsl(211, 90, 64),
    warning: hsl(35, 95, 56),
    white: '#ffffff',
    chart: ['#0a84ff', '#30d158', '#ff9f0a', '#ff453a', '#64d2ff', '#ffd60a', '#ff375f', '#40c8e0', '#ac8e68', '#98989d'],
    gradient: [hsl(211, 100, 64), hsl(211, 100, 56), hsl(211, 96, 46)],
  },
  radius: { card: 18, input: 12, button: 999, sheet: 22 },
  fonts: {},
  cardStyle: { borderWidth: 1, shadow: 'soft' },
  sidebar: {
    background: hsl(220, 18, 12),
    foreground: hsl(210, 18, 88),
    primary: hsl(211, 100, 62),
    primaryForeground: hsl(0, 0, 100),
    accent: hsl(220, 12, 22),
    accentForeground: hsl(210, 18, 92),
    border: 'hsla(0, 0%, 100%, 0.08)',
  },
  fab: { gradient: true, borderWidth: 3, borderColor: null, shadow: 'glow' },
  decor: { backdrop: 'aurora', scrim: '0,0,0' },
  glass: true,
};

export const palettes: Record<BuiltinPaletteId, Palette> = {
  light, dark, craft, telegram, botanical, candy, mondrian, rococo, washi, noir, frost, 'frost-dark': frostDark,
};

/** 主题选择器展示顺序(system 由 ThemeProvider 单独处理) */
export const paletteOrder: BuiltinPaletteId[] = ['light', 'dark', 'craft', 'telegram', 'botanical', 'candy', 'mondrian', 'rococo', 'washi', 'noir', 'frost', 'frost-dark'];

export const defaultThemeId: ThemeId = 'system';

/** 后端下发的移动端自定义主题定义（mobile.json 规范化后，缺失字段按 mode 回退内置 light/dark） */
export interface CustomMobileThemeDef {
  name: string;
  description?: string;
  mode: 'light' | 'dark';
  colors?: Partial<Omit<ThemeColors, 'chart' | 'gradient'>> & { chart?: string[]; gradient?: string[] };
  radius?: Partial<ThemeRadius>;
  fonts?: ThemeFonts;
  cardStyle?: Partial<ThemeCardStyle>;
  fab?: Partial<Omit<ThemeFab, 'image'>>;
  /** decor.backgroundImage / cardImage 为已解析的远程图片 URL（由 services/themes 转换） */
  decor?: Partial<Omit<ThemeDecor, 'backgroundImage' | 'cardImage'>> & { backgroundImage?: string; cardImage?: string };
  glass?: boolean;
  sidebar?: Partial<ThemeSidebarColors>;
  /** 主题插槽（图片为已解析的远程 URL） */
  slots?: {
    homeHero?: string;
    homeBannerText?: string;
    emptyState?: string;
    categoryIcons?: Record<string, string>;
    iconSet?: Record<string, string>;
    statCardColors?: ThemeStatCardColors;
    cardIllustrations?: Record<string, string>;
    headerBanner?: string;
    decorations?: Array<{ image: string; position: ThemeDecorationPosition; offsetX?: number; offsetY?: number; size?: number; opacity?: number; animation?: ThemeMotionName; duration?: number; delay?: number }>;
    tabBar?: ThemeTabBar;
    motions?: {
      hero?: ThemeMotion;
      banner?: ThemeMotion;
      empty?: ThemeMotion;
      cardArt?: ThemeMotion;
    };
  };
}

/** 自定义移动端主题调色板注册表（由 ThemeProvider 登录后从后端拉取并刷新） */
const customPalettes: Record<string, Palette> = {};
const customPaletteOrder: string[] = [];

function buildCustomPalette(id: string, def: CustomMobileThemeDef): Palette {
  const base = def.mode === 'dark' ? palettes.dark : palettes.light;
  const colors: ThemeColors = {
    ...base.colors,
    ...(def.colors ?? {}),
    chart: def.colors?.chart ?? base.colors.chart,
    gradient: (def.colors?.gradient as [string, string, string] | undefined) ?? base.colors.gradient,
  };
  // 自定义主题的背景图/卡片图：服务端下发素材相对路径，services/themes 已转为绝对 URL 字符串
  const { backgroundImage: bgOverride, cardImage: cardOverride, ...decorRest } = def.decor ?? {};
  const decor: ThemeDecor = {
    ...base.decor,
    ...decorRest,
    ...(typeof bgOverride === 'string' && bgOverride ? { backgroundImage: { uri: bgOverride } } : {}),
    ...(typeof cardOverride === 'string' && cardOverride ? { cardImage: { uri: cardOverride } } : {}),
  };
  const rawSlots = def.slots;
  const uriMap = (map?: Record<string, string>) =>
    map ? Object.fromEntries(Object.entries(map).map(([k, v]) => [k, { uri: v }])) : undefined;
  const slots: ThemeSlots | undefined = rawSlots
    ? {
        ...(rawSlots.homeHero ? { homeHero: { uri: rawSlots.homeHero } } : {}),
        ...(rawSlots.homeBannerText ? { homeBannerText: rawSlots.homeBannerText } : {}),
        ...(rawSlots.emptyState ? { emptyState: { uri: rawSlots.emptyState } } : {}),
        ...(rawSlots.categoryIcons ? { categoryIcons: uriMap(rawSlots.categoryIcons) } : {}),
        ...(rawSlots.iconSet ? { iconSet: uriMap(rawSlots.iconSet) } : {}),
        ...(rawSlots.statCardColors ? { statCardColors: rawSlots.statCardColors } : {}),
        ...(rawSlots.cardIllustrations ? { cardIllustrations: uriMap(rawSlots.cardIllustrations) } : {}),
        ...(rawSlots.headerBanner ? { headerBanner: { uri: rawSlots.headerBanner } } : {}),
        ...(rawSlots.decorations
          ? { decorations: rawSlots.decorations.map((d) => ({ ...d, image: { uri: d.image } })) }
          : {}),
        ...(rawSlots.tabBar ? { tabBar: rawSlots.tabBar } : {}),
        ...(rawSlots.motions ? { motions: rawSlots.motions } : {}),
      }
    : undefined;
  return {
    id,
    name: def.name,
    description: def.description ?? '',
    mode: def.mode,
    colors,
    radius: { ...base.radius, ...(def.radius ?? {}) },
    fonts: { ...base.fonts, ...(def.fonts ?? {}) },
    cardStyle: { ...base.cardStyle, ...(def.cardStyle ?? {}) },
    sidebar: def.sidebar ? { ...(base.sidebar ?? fallbackSidebar(base)), ...def.sidebar } : base.sidebar,
    fab: def.fab ? { ...(base.fab ?? fallbackFab()), ...def.fab } : base.fab,
    decor,
    glass: def.glass ?? base.glass,
    ...(slots ? { slots } : {}),
  };
}

function fallbackSidebar(p: Palette): ThemeSidebarColors {
  return {
    background: p.colors.card,
    foreground: p.colors.foreground,
    primary: p.colors.primary,
    primaryForeground: p.colors.primaryForeground,
    accent: p.colors.muted,
    accentForeground: p.colors.foreground,
    border: p.colors.border,
  };
}

function fallbackFab(): ThemeFab {
  return { gradient: true, borderWidth: 4, borderColor: null, shadow: 'glow' };
}

/** 用后端返回的移动端自定义主题刷新调色板注册表，返回自定义主题 id 列表 */
export function setCustomMobilePalettes(items: Array<{ id: string; def: CustomMobileThemeDef }>): string[] {
  for (const key of Object.keys(customPalettes)) delete customPalettes[key];
  customPaletteOrder.length = 0;
  for (const { id, def } of items) {
    if (!id || id in palettes) continue;
    customPalettes[id] = buildCustomPalette(id, def);
    customPaletteOrder.push(id);
  }
  return [...customPaletteOrder];
}

/** 当前可用的自定义移动端主题 id 列表 */
export function getCustomPaletteIds(): string[] {
  return [...customPaletteOrder];
}

/** 某个 id 是否是当前可用的主题（内置或已加载的自定义主题） */
export function hasPalette(id: string): boolean {
  return id in palettes || id in customPalettes;
}

export function getPalette(id: PaletteId): Palette {
  const p = customPalettes[id] ?? palettes[id as BuiltinPaletteId] ?? palettes.light;
  if (p.sidebar && p.fab) return p;
  // 未声明的主题(light/dark/candy):侧边栏与卡片同面、FAB 渐变 pill,派生回退值保持原视觉
  return {
    ...p,
    sidebar: p.sidebar ?? fallbackSidebar(p),
    fab: p.fab ?? fallbackFab(),
  };
}
