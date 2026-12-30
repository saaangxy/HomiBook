import type { ToolDef } from '../ai/tools/types.js'
import { ALL_TOOLS } from '../ai/tools/index.js'

/**
 * MCP 对外暴露的工具目录。
 *
 * 复用 AI 助手的工具实现，但不直接照搬全部能力：
 * - 依赖前端确认卡 / 附件 / 会话状态的工具（导入、选图、切换账本、建议选项）不暴露；
 * - 联网搜索类工具不暴露（外网访问与费用由 AI 助手侧单独控制）；
 * - 写操作单独归类，由系统配置 mcpWriteEnabled 控制是否下发；
 * - 主题工具（category === '主题'）由独立开关 mcpThemeEnabled 控制，不受写操作开关影响。
 */

export interface McpToolMeta {
  name: string
  displayName: string
  description: string
  category: string
  /** 会修改数据（创建/更新/删除/调账等） */
  write: boolean
  /** 执行前需要解析账本上下文 */
  needsBook: boolean
  inputSchema: Record<string, unknown>
  /** list_books 由 MCP 层自行实现，没有对应 ToolDef */
  tool?: ToolDef
}

/** 只读类工具：按业务分类分组 */
const READ_TOOL_GROUPS: Array<{ category: string; names: string[] }> = [
  {
    category: '查询',
    names: [
      'query_records',
      'query_accounts',
      'query_budgets',
      'query_categories',
      'get_stats',
      'query_balance_history',
      'query_members',
    ],
  },
  {
    category: '固定收支',
    names: ['query_recurring', 'query_repayment_plan', 'loan_preview'],
  },
  {
    category: '流水',
    names: ['detect_duplicates'],
  },
  {
    category: '记忆',
    names: ['search_memory', 'list_memories'],
  },
]

/** 写操作工具 */
const WRITE_TOOL_GROUPS: Array<{ category: string; names: string[] }> = [
  {
    category: '流水',
    names: [
      'create_record',
      'update_record',
      'delete_record',
      'batch_create_records',
      'batch_update_records',
      'batch_delete_records',
      'clone_record',
      'offset_records',
    ],
  },
  {
    category: '预算',
    names: ['set_budget', 'delete_budget', 'batch_create_budgets', 'copy_budgets'],
  },
  {
    category: '账户',
    names: ['create_account', 'update_account', 'delete_account', 'adjust_balance'],
  },
  {
    category: '固定收支',
    names: ['create_recurring', 'update_recurring', 'delete_recurring', 'toggle_recurring'],
  },
  {
    category: '账本',
    names: ['create_book'],
  },
  {
    category: '记忆',
    names: ['save_memory', 'delete_memory'],
  },
]

/** 不依赖账本上下文：账本创建与用户级记忆 */
const BOOKLESS_TOOLS = new Set([
  'create_book',
  'search_memory',
  'list_memories',
  'save_memory',
  'delete_memory',
])

const TOOL_MAP = new Map(ALL_TOOLS.map((t) => [t.name, t]))

/** 给账本级工具补一个可选的 bookId 入参 */
function withBookParam(parameters: Record<string, unknown>): Record<string, unknown> {
  const props = (parameters.properties as Record<string, unknown> | undefined) ?? {}
  return {
    ...parameters,
    properties: {
      ...props,
      bookId: {
        type: 'string',
        description: '账本 ID（可先调用 list_books 获取）；不传时使用默认账本',
      },
    },
  }
}

function buildMeta(name: string, category: string, write: boolean): McpToolMeta {
  const tool = TOOL_MAP.get(name)
  if (!tool) throw new Error(`MCP 工具未注册: ${name}`)
  const needsBook = !BOOKLESS_TOOLS.has(name)
  return {
    name,
    displayName: tool.displayName,
    description: tool.description,
    category,
    write,
    needsBook,
    inputSchema: needsBook ? withBookParam(tool.parameters) : tool.parameters,
    tool,
  }
}

const listBooksMeta: McpToolMeta = {
  name: 'list_books',
  displayName: '账本列表',
  description: '列出当前用户可访问的所有账本（ID、名称、角色、成员数）。其它工具不传 bookId 时使用默认账本。',
  category: '账本',
  write: false,
  needsBook: false,
  inputSchema: {
    type: 'object',
    properties: {},
  },
}

const READ_TOOLS: McpToolMeta[] = READ_TOOL_GROUPS.flatMap((g) =>
  g.names.map((name) => buildMeta(name, g.category, false)),
)

const WRITE_TOOLS: McpToolMeta[] = WRITE_TOOL_GROUPS.flatMap((g) =>
  g.names.map((name) => buildMeta(name, g.category, true)),
)

/** 自定义主题类工具：由 MCP 层直接实现（不依赖账本上下文） */
const THEME_READ_TOOLS: McpToolMeta[] = [
  {
    name: 'get_theme_guide',
    displayName: '主题编写指南',
    description: '获取 HomiBook 自定义主题编写规范（Web theme.json/theme.css/assets 与移动端 mobile.json 两套独立定义、校验规则、MCP 上传示例）。编写主题前先调用它。',
    category: '主题',
    write: false,
    needsBook: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_themes',
    displayName: '主题列表',
    description: '列出当前用户可用的自定义主题（全局主题 + 自己的个人主题），可按端过滤。',
    category: '主题',
    write: false,
    needsBook: false,
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['web', 'mobile'],
          description: '按端过滤：web 只返回含 Web 定义的主题，mobile 只返回含移动端定义的主题；不传返回全部',
        },
      },
    },
  },
]

const THEME_WRITE_TOOLS: McpToolMeta[] = [
  {
    name: 'upload_theme',
    displayName: '上传自定义主题',
    description: '上传或覆盖更新自定义主题（结构化 JSON 参数）。web 定义（theme.json 的 vars/css 等）与 mobile 定义（mobile.json 调色板等）是两份独立定义，至少提供一份；同 id 重复上传只替换本次提供的端定义。scope=global 需要管理员权限。',
    category: '主题',
    write: true,
    needsBook: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '主题 id：小写字母开头，仅含小写字母/数字/连字符，2-32 位；内置 id 保留' },
        scope: { type: 'string', enum: ['personal', 'global'], description: '归属：personal（默认，仅自己可见）或 global（全局，仅管理员）' },
        web: {
          type: 'object',
          description: 'Web 端主题定义（对应 theme.json + 可选 theme.css/assets）',
          properties: {
            name: { type: 'string', description: '显示名，1-40 字符' },
            description: { type: 'string', description: '描述，≤200 字符' },
            mode: { type: 'string', enum: ['light', 'dark'], description: '明暗模式' },
            fontFamily: { type: 'string', description: 'CSS font-family 字符串' },
            vars: {
              type: 'object',
              description: 'CSS 变量表，值为 "H S% L%" 格式 HSL 三元组；必填核心变量 --background/--foreground/--card/--primary/--primary-foreground/--accent/--border/--sidebar-background，其余按 mode 继承内置 light/dark',
              additionalProperties: { type: 'string' },
            },
            css: { type: 'string', description: '可选自定义 CSS（自动加 [data-theme="<id>"] 作用域；禁 @import 与外部 URL，资源只能引用 assets/ 或 data:）' },
            assets: {
              type: 'array',
              description: '可选资源文件（CSS 引用的图片/字体）',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: 'assets/ 下的相对路径，如 paper.png 或 textures/paper.png' },
                  contentBase64: { type: 'string', description: '文件内容 base64' },
                },
                required: ['path', 'contentBase64'],
              },
            },
            slots: {
              type: 'object',
              description: '主题插槽：{ homeHero?, homeBannerText?, emptyState?, headerBanner?, categoryIcons?, iconSet?（功能图标名→图标路径）, statCardColors?（收入/支出/结余/账户卡片底色）, cardIllustrations?（卡片 key→插画路径）, decorations?（固定装饰图数组，支持 animation/duration/delay 循环动效）, motions?（hero/banner/empty/cardArt 元素动效）, tabBar?（移动端底栏样式） }',
            },
          },
        },
        mobile: {
          type: 'object',
          description: '移动端主题定义（对应 mobile.json，独立于 web 定义）',
          properties: {
            name: { type: 'string', description: '显示名，1-40 字符' },
            description: { type: 'string', description: '描述，≤200 字符' },
            mode: { type: 'string', enum: ['light', 'dark'], description: '明暗模式' },
            colors: { type: 'object', description: '颜色覆盖（background/card/foreground/primary/... 以及 chart[3-12]、gradient[3]）' },
            radius: { type: 'object', description: '圆角：{ card, input, button, sheet }，0-100（button 可填 999 表示胶囊形）' },
            fonts: { type: 'object', description: '字体：{ regular, medium, bold, display, numeric }；可填已预加载字体名，或 assets/ 下字体文件路径（如 fonts/pixel.ttf，移动端会动态加载）' },
            cardStyle: { type: 'object', description: '{ borderWidth: 0-8, shadow: soft|tinted|none|hard, innerBorderWidth?: 0-8, innerBorderColor?: 颜色字符串（内描边/双层边框） }' },
            fab: { type: 'object', description: '{ gradient, borderWidth, borderColor, shadow: glow|hard }' },
            decor: { type: 'object', description: '{ backdrop, scrim, backgroundImage（assets/ 下的图片路径，整页背景图）, cardImage（卡片纹理/插画图片路径）, backgroundScrim, cardImageOpacity, chromeCardImageOpacity, patternOpacity }' },
            glass: { type: 'boolean', description: '毛玻璃质感' },
            sidebar: { type: 'object', description: '侧栏色组：{ background, foreground, primary, primaryForeground, accent, accentForeground, border }' },
            slots: {
              type: 'object',
              description: '主题插槽：{ homeHero?, homeBannerText?, emptyState?, headerBanner?, categoryIcons?, iconSet?, statCardColors?, cardIllustrations?, decorations?（含 animation/duration/delay 循环动效）, motions?（hero/banner/empty/cardArt 元素动效）, tabBar? }（图片均为 assets/ 下相对路径）',
            },
            assets: {
              type: 'array',
              description: '可选移动端素材文件（如 decor.backgroundImage 引用的整页背景图），与 web.assets 共用 assets/ 目录',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: 'assets/ 下的相对路径，如 bg.jpg' },
                  contentBase64: { type: 'string', description: '文件内容 base64' },
                },
                required: ['path', 'contentBase64'],
              },
            },
          },
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_theme',
    displayName: '删除自定义主题',
    description: '删除自定义主题（个人主题仅所有者可删，全局主题仅管理员可删）；正在使用它的用户会自动回退到跟随系统/内置主题。',
    category: '主题',
    write: true,
    needsBook: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要删除的主题 id' },
      },
      required: ['id'],
    },
  },
]

export const MCP_READ_TOOLS: McpToolMeta[] = [listBooksMeta, ...READ_TOOLS, ...THEME_READ_TOOLS]
export const MCP_WRITE_TOOLS: McpToolMeta[] = [...WRITE_TOOLS, ...THEME_WRITE_TOOLS]
export const MCP_ALL_TOOLS: McpToolMeta[] = [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS]

const isThemeTool = (t: McpToolMeta) => t.category === '主题'

/** 按开关返回可下发的工具：账本写操作看 writeEnabled，主题工具看独立的 themeEnabled */
export function listMcpTools(writeEnabled: boolean, themeEnabled: boolean): McpToolMeta[] {
  return [
    ...MCP_READ_TOOLS.filter((t) => !isThemeTool(t)),
    ...(writeEnabled ? MCP_WRITE_TOOLS.filter((t) => !isThemeTool(t)) : []),
    ...(themeEnabled ? MCP_ALL_TOOLS.filter(isThemeTool) : []),
  ]
}

/** 设置页展示用的完整目录（含未开启的写操作） */
export function getMcpCatalog() {
  return MCP_ALL_TOOLS.map((t) => ({
    name: t.name,
    displayName: t.displayName,
    description: t.description,
    category: t.category,
    write: t.write,
  }))
}
