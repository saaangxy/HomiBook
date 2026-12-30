/**
 * 应用内给 LLM 的自定义主题编写指南（SKILL 文档）。
 * 前端弹窗可复制/下载，MCP 工具 get_theme_guide 返回同一份内容。
 */
export const THEME_GUIDE_MARKDOWN = `# HomiBook 自定义主题编写指南（给 LLM / 作者的 SKILL）

你的目标：帮用户编写一个 HomiBook 自定义主题，并通过 MCP 工具 \`upload_theme\`（或让用户在网页主题面板上传 zip/文件夹）安装它。

## 一、核心概念

- **两端独立**：Web 端主题与移动端主题是**两份独立的主体文件**，共用同一个主题 id：
  - Web 端：\`theme.json\`（必需）+ 可选 \`theme.css\` + 可选 \`assets/\`
  - 移动端：\`mobile.json\`（独立文件，不依赖 theme.json，也不读取 assets/）
- 一个主题包可以只含 Web 定义、只含移动端定义，或两者都含。上传时**只替换本次提供的端定义**，另一端的定义保持不动。
- **主题 id**：小写字母开头，仅含小写字母/数字/连字符，2-32 位（如 \`ink-garden\`）。所有自定义主题 id 全局唯一；内置 id 保留不可用：\`system, light, dark, craft, telegram, botanical, candy, mondrian, rococo, washi, noir, frost, frost-dark\`。
- **归属**：\`scope: "personal"\`（默认，仅自己可见可用）或 \`scope: "global"\`（仅管理员可发布，所有用户可选）。
- **覆盖更新**：同一所有者重复上传相同 id 会覆盖更新对应端的定义（适合反复改稿）；被其他用户或全局主题占用的 id 会被拒绝。
- **删除回退**：主题被删除后，正在使用它的用户自动回退（跟随系统 / 内置 light、dark）。

## 二、Web 主题

### 目录结构

\`\`\`
my-theme/
├── theme.json        # 必需：元数据 + CSS 变量
├── theme.css         # 可选：自定义特效样式（自动限定作用域）
├── mobile.json       # 可选：移动端独立定义（见下一节）
└── assets/           # 可选：theme.css 引用的字体/图片（仅 Web 使用）
    ├── paper.png
    └── my-font.woff2
\`\`\`

打包成 zip 时，可以把这些文件直接放在 zip 根目录，也可以统一包在一层文件夹里。

### theme.json

\`\`\`json
{
  "id": "ink-garden",
  "name": "墨园",
  "description": "宣纸底、墨绿主色、朱砂点缀",
  "mode": "light",
  "fontFamily": "\\"Noto Serif SC\\", \\"Songti SC\\", serif",
  "vars": {
    "--background": "42 38% 94%",
    "--foreground": "215 28% 20%",
    "--card": "42 30% 98%",
    "--primary": "150 40% 32%",
    "--primary-foreground": "42 35% 96%",
    "--accent": "6 58% 47%",
    "--border": "30 16% 73%",
    "--sidebar-background": "160 12% 19%"
  }
}
\`\`\`

字段说明：
- \`id\`（必填）：主题 id。
- \`name\`（必填）：显示名，1-40 字符。
- \`description\`（可选）：描述，≤200 字符。
- \`mode\`（必填）：\`"light"\` 或 \`"dark"\`。决定暗色变体（\`dark:\` 样式）与浏览器 \`color-scheme\`。
- \`fontFamily\`（可选）：CSS font-family 字符串，≤200 字符。
- \`vars\`（必填）：CSS 变量表。**值必须是 HSL 三元组格式 \`"H S% L%"\`**（例如 \`"42 38% 94%"\`），因为前端以 \`hsl(var(--x))\` 消费。

**核心必填变量**（缺一不可）：
\`--background\`、\`--foreground\`、\`--card\`、\`--primary\`、\`--primary-foreground\`、\`--accent\`、\`--border\`、\`--sidebar-background\`。

其余变量可省略，会按 \`mode\` 从内置 \`light\` / \`dark\` 主题继承。完整可用变量白名单：
\`--background\`、\`--foreground\`、\`--card\`、\`--card-foreground\`、\`--popover\`、\`--popover-foreground\`、\`--primary\`、\`--primary-foreground\`、\`--secondary\`、\`--secondary-foreground\`、\`--muted\`、\`--muted-foreground\`、\`--accent\`、\`--accent-foreground\`、\`--destructive\`、\`--destructive-foreground\`、\`--border\`、\`--input\`、\`--ring\`、\`--sidebar-background\`、\`--sidebar-foreground\`、\`--sidebar-primary\`、\`--sidebar-primary-foreground\`、\`--sidebar-accent\`、\`--sidebar-accent-foreground\`、\`--sidebar-border\`、\`--sidebar-ring\`。

未知变量名会报错；变量值不是 HSL 三元组会报错。

### theme.css（可选）

- 直接写普通选择器即可，服务端会自动加上 \`[data-theme="<id>"]\` 作用域前缀，例如 \`.card { ... }\` 会变成 \`[data-theme="<id>"] .card { ... }\`。
- \`:root\` / \`html\` 会被映射到作用域根 \`[data-theme="<id>"]\`（主题变量本身请写在 \`theme.json\` 的 \`vars\` 里，不要用 CSS 覆盖）。
- 支持的 at-rule：\`@media\`、\`@supports\`、\`@container\`、\`@layer\`、\`@keyframes\`（含 \`@-webkit-keyframes\`）、\`@font-face\`；其余一律拒绝。
- **禁止** \`@import\`、\`@charset\`、\`@namespace\`、\`expression()\`、\`javascript:\`、\`-moz-binding\`、\`behavior\`。
- **禁止外部 URL**：\`url()\` 只允许 \`data:\` 或包内 \`assets/\` 相对路径（如 \`url("./assets/paper.png")\` 或 \`url("assets/paper.png")\`），服务端会重写为 \`/api/themes/<id>/assets/paper.png\`。
- 文件大小 ≤ 400KB。
- 不要写嵌套选择器（CSS nesting）和 \`:is()\` 里放逗号列表以外的复杂结构，保持扁平的普通规则最稳妥。

示例：

\`\`\`css
body {
  background-image: url("assets/paper.png");
}

.card:not([role="dialog"]) {
  border-radius: 10px;
  box-shadow: 0 1px 0 hsl(var(--border)), 0 8px 20px hsl(var(--foreground) / 0.06);
}

@font-face {
  font-family: "Theme Hand";
  src: url("assets/hand.woff2") format("woff2");
  font-display: swap;
}

button[class~="bg-primary"] {
  letter-spacing: 0.02em;
}
\`\`\`

### 主题插槽 slots（可选，Web 与移动端共用）

\`theme.json\` 和 \`mobile.json\` 都可以声明 \`slots\`，让主题控制应用里的内容型视觉位（图片均为 \`assets/\` 下的相对路径）：

\`\`\`json
"slots": {
  "homeHero": "pig.png",
  "homeBannerText": "理财小能手\\n一起加油吧！",
  "emptyState": "empty.png",
  "categoryIcons": { "餐饮": "coffee.png", "购物": "bag.png", "工资": "money-bag.png", "EXPENSE": "expense.png" }
}
\`\`\`

- \`homeHero\`：首页主视觉插画（如像素角色），显示在首页顶部问候区上方。
- \`homeBannerText\`：首页气泡文案（≤120 字符，支持 \`\\n\` 换行）。
- \`emptyState\`：空状态插画，用于列表为空时的占位图（如暂无流水）。
- \`categoryIcons\`：分类图标映射，键为分类名或分类编码（如 \`餐饮\`、\`EXPENSE\`），值为图标图片路径；在流水列表/分类分布中优先展示该图标。
- \`iconSet\`：功能图标映射，键为图标名（如 \`home\`、\`stats\`、\`calendar\`、\`settings\`、\`wallet\`、\`income\`、\`expense\`、\`net\`、\`records\`、\`accounts\`、\`budget\`、\`recurring\`、\`books\`、\`users\`、\`audit\`），值为像素图标路径，用于替换导航/统计卡片等功能图标。
- \`statCardColors\`：语义卡片配色 \`{ income?, expense?, net?, accounts?, foreground?, mutedForeground? }\`，值为颜色字符串，用于给收入/支出/结余/账户卡片设置不同底色（移动端用于首页收支面板）。
- \`cardIllustrations\`：卡片插画映射，键为卡片 key（\`hero\`、\`accounts\`、\`budget\`、\`trend\`、\`category\`、\`recent\` 等），值为插画路径，渲染在对应卡片右下角。
- \`headerBanner\`：首页顶部横幅图片路径（通栏显示）。
- \`decorations\`：固定装饰图数组（最多 8 项）：\`[{ "image": "coin.png", "position": "top-right"|"top-left"|"bottom-right"|"bottom-left"|"top-center", "offsetX"?: -400~2000, "offsetY"?: -400~2000, "size"?: 8~400, "opacity"?: 0~1, "animation"?: "none"|"float"|"bob"|"sway"|"pulse"|"spin"|"sparkle", "duration"?: 200~20000, "delay"?: 0~10000 }]\`，用于任意位置的小装饰（金币、星星等）；\`animation\` 为循环动效（float 上下漂浮 / bob 上下微晃 / sway 左右摇摆 / pulse 呼吸缩放 / spin 旋转 / sparkle 闪烁），\`duration\` 为单次周期毫秒，\`delay\` 为起始延迟毫秒。
- \`motions\`：元素循环动效：\`{ "hero"?: { "animation": "...", "duration"?: 200~20000, "delay"?: 0~10000 }, "banner"?: {...}, "empty"?: {...}, "cardArt"?: {...} }\`，分别作用于首页主视觉插画、顶部横幅、空状态插画与卡片插画；\`animation\` 取值与 decorations 相同。系统会自动遵循「减少动态效果」偏好。

### assets/（可选，Web 与移动端共用）

- 供 \`theme.css\` 的 \`url()\` / \`@font-face\` 引用，也供 \`mobile.json\` 的 \`decor.backgroundImage\` 引用整页背景图。
- 允许扩展名：\`.png .jpg .jpeg .webp .gif .avif .woff .woff2 .ttf .otf\`（**不允许 .svg**）。
- 单个文件 ≤ 6MB，最多 60 个文件；主题包（zip 解压后 / 全部文件合计）≤ 16MB。
- 文件名与子目录仅允许字母、数字、点、下划线、连字符；不允许 \`..\`。
- 只含 \`mobile.json\` 的主题包也可以携带 \`assets/\`（用于整页背景图）。
- 重复上传时素材按路径合并写入：同名文件覆盖，未提供的旧资源保留，不会误删另一端的素材。

## 三、移动端主题（mobile.json，独立文件）

移动端（React Native）没有 CSS，使用独立的调色板定义。\`mobile.json\` 是独立的可选文件，与 \`theme.json\` 共用主题 id（两者同时存在时 id 必须一致）。

\`\`\`json
{
  "id": "ink-garden",
  "name": "墨园",
  "description": "宣纸底、墨绿主色",
  "mode": "light",
  "colors": {
    "background": "hsl(42, 38%, 94%)",
    "card": "hsl(42, 30%, 98%)",
    "foreground": "hsl(215, 28%, 20%)",
    "primary": "hsl(150, 40%, 32%)",
    "primaryForeground": "#f7f2e8",
    "accent": "hsl(6, 58%, 47%)",
    "border": "hsl(30, 16%, 73%)",
    "gradient": ["hsl(150, 45%, 38%)", "hsl(150, 40%, 32%)", "hsl(160, 35%, 26%)"]
  },
  "radius": { "card": 14, "input": 10, "button": 999, "sheet": 20 },
  "fonts": { "regular": "System", "bold": "System" },
  "cardStyle": { "borderWidth": 1, "shadow": "soft" },
  "fab": { "gradient": true, "borderWidth": 4, "borderColor": null, "shadow": "glow" },
  "decor": { "backdrop": "fiber", "scrim": "0,0,0" },
  "glass": false,
  "sidebar": {
    "background": "hsl(160, 12%, 19%)",
    "foreground": "hsl(42, 28%, 88%)",
    "primary": "hsl(6, 55%, 52%)",
    "primaryForeground": "#f7f2e8",
    "accent": "hsl(160, 10%, 25%)",
    "accentForeground": "hsl(42, 28%, 88%)",
    "border": "hsl(160, 10%, 14%)"
  }
}
\`\`\`

字段说明（除 \`id/name/mode\` 外全部可选，缺失字段用内置 \`light\` / \`dark\` 调色板按 \`mode\` 回退）：
- \`id\`（必填）：主题 id。
- \`name\`（必填）、\`description\`（可选）、\`mode\`（必填：\`light\` / \`dark\`）。
- \`colors\`：可覆盖的颜色字段：
  \`background, card, elevated, foreground, muted, mutedForeground, border, hairline, primary, primaryForeground, secondary, secondaryForeground, accent, accentForeground, destructive, ring, income, expense, transfer, warning, white\`，
  以及 \`chart\`（3-12 个颜色字符串的数组，图表色板）、\`gradient\`（3 个颜色字符串的数组）。颜色值可为 \`hsl(...)\`、\`#hex\`、\`rgb(...)\` 或颜色名。
- \`radius\`：\`{ card, input, button, sheet }\`，数值 0-100（\`button\` 可填 \`999\` 表示胶囊形）。
- \`fonts\`：\`{ regular, medium, bold, display, numeric }\`。可填移动端已预加载的字体名/系统字体（如 \`System\`、\`JetBrainsMono_400Regular\`），也可以填 \`assets/\` 下的字体文件路径（如 \`fonts/pixel.ttf\`，支持 \`.ttf/.otf/.woff/.woff2\`，移动端会动态下载并加载该字体）。
- \`cardStyle\`：\`{ borderWidth: 0-8, shadow: "soft" | "tinted" | "none" | "hard", innerBorderWidth?: 0-8, innerBorderColor?: 颜色字符串 }\`；\`innerBorderWidth\` 会绘制内描边，实现双层像素边框。
- \`fab\`：\`{ gradient: boolean, borderWidth: 0-12, borderColor: 颜色字符串 | null, shadow: "glow" | "hard" }\`。
- \`decor\`：\`{ backdrop: "none"|"ledger"|"scanlines"|"fiber"|"grid"|"lace"|"washi"|"gold"|"aurora", scrim: "r,g,b", backgroundImage?: "assets/ 下的图片路径（如 bg.jpg，整页背景图）", backgroundScrim?: 0-1, cardImageOpacity?: 0-1, chromeCardImageOpacity?: 0-1, patternOpacity?: 0-1 }\`。
  设置 \`decor.backgroundImage\` 后，移动端用整页背景图替代程序化底纹（cover 铺满），并按 \`backgroundScrim\`（浅色默认 0.4 / 深色默认 0.6）压一层主题底色保证文字可读；图片需放在主题包 \`assets/\` 中。
- \`decor.cardImage\`（可选）：卡片纹理/插画图片路径（\`assets/\` 下），铺在卡片面上，透明度由 \`cardImageOpacity\`（0-1，默认 0.55）控制。
- \`slots\`（可选）：同 Web 端的主题插槽，支持 \`homeHero\`、\`homeBannerText\`、\`emptyState\`、\`categoryIcons\`，图片均放在 \`assets/\` 中。
- \`glass\`：布尔值，毛玻璃质感。
- \`sidebar\`：\`{ background, foreground, primary, primaryForeground, accent, accentForeground, border }\` 颜色字符串。

## 四、通过 MCP 上传（推荐流程）

已接入 HomiBook MCP 时：
1. 调用 \`get_theme_guide\` 获取本指南（你正在读的就是它）。
2. 调用 \`list_themes\`（可选参数 \`platform: "web" | "mobile"\`）查看现有主题，避免 id 冲突。
3. 设计主题：建议浅色主题保证正文与背景对比度（\`foreground\` 与 \`background\` 明度差足够），卡片 \`card\` 与 \`background\` 可区分，\`primary-foreground\` 与 \`primary\` 对比清晰。
4. 调用 \`upload_theme\` 上传（结构化 JSON 参数）：

\`\`\`json
{
  "id": "ink-garden",
  "scope": "personal",
  "web": {
    "name": "墨园",
    "description": "宣纸底、墨绿主色、朱砂点缀",
    "mode": "light",
    "fontFamily": "\\"Noto Serif SC\\", serif",
    "vars": {
      "--background": "42 38% 94%",
      "--foreground": "215 28% 20%",
      "--card": "42 30% 98%",
      "--primary": "150 40% 32%",
      "--primary-foreground": "42 35% 96%",
      "--accent": "6 58% 47%",
      "--border": "30 16% 73%",
      "--sidebar-background": "160 12% 19%"
    },
    "css": ".card:not([role=\\"dialog\\"]) { border-radius: 10px; }",
    "assets": [
      { "path": "paper.png", "contentBase64": "<base64>" }
    ]
  },
  "mobile": {
    "name": "墨园",
    "description": "宣纸底、墨绿主色",
    "mode": "light",
    "colors": { "background": "hsl(42, 38%, 94%)", "primary": "hsl(150, 40%, 32%)" },
    "radius": { "card": 14, "button": 999 },
    "decor": { "backdrop": "fiber", "backgroundImage": "bg.jpg", "backgroundScrim": 0.35 },
    "assets": [
      { "path": "bg.jpg", "contentBase64": "<base64>" }
    ]
  }
}
\`\`\`

说明：
- \`web\` 与 \`mobile\` 至少提供一份；只传 \`web\` 不会影响该主题已有的移动端定义，反之亦然。
- \`web.css\` 与 zip 里的 \`theme.css\` 规则完全一致（自动加作用域、禁外链）。
- \`web.assets[].path\` / \`mobile.assets[].path\` 为 \`assets/\` 下的相对路径（可省略 \`assets/\` 前缀），\`contentBase64\` 为文件内容的 base64；两端共用 \`assets/\` 目录。
- 移动端整页背景图：\`mobile.decor.backgroundImage\` 填素材相对路径（如 \`bg.jpg\`），并把图片放进 \`mobile.assets\`（zip/文件夹上传则放进 \`assets/\`）。
- \`scope: "global"\` 需要当前账号为管理员；普通用户只能发布 \`personal\`。
- 上传成功后让用户刷新页面（或在主题面板选择新主题）即可看到效果。
5. 迭代：修改后再次调用 \`upload_theme\` 使用相同 id 覆盖更新即可。
6. 删除：调用 \`delete_theme\`（参数 \`{ "id": "ink-garden" }\`）。

注意：主题工具（\`get_theme_guide\` / \`list_themes\` / \`upload_theme\` / \`delete_theme\`）由 HomiBook 设置里的「允许主题工具」开关单独控制（独立于「允许写操作」）；未开启时这些工具不会出现在工具列表中。

## 五、通过网页上传

在「设置 → 主题外观 → 管理自定义主题」中：
- 选择 **zip 压缩包** 或 **主题文件夹**（文件夹会在浏览器本地打包后上传）；
- 管理员可勾选「发布为全局主题」；
- 列表会显示每个主题包含 Web 定义 / 移动端定义，可删除或重新上传覆盖。

## 六、常见错误

- 缺少核心变量 → 按报错补齐 \`vars\`。
- 变量值不是 \`"H S% L%"\` 三元组（如写成 \`#f7f2e8\` 或 \`hsl(...)\`）→ 改成三元组。
- 使用了内置 id 或已被他人/全局占用的 id → 换一个 id。
- \`theme.css\` 里写了 \`@import\` 或 \`url(https://...)\` → 删除外链，资源放进 \`assets/\`。
- 资源放了 \`.svg\` 或超过大小限制 → 换格式 / 压缩体积。
- 同时提供 \`theme.json\` 与 \`mobile.json\` 但 id 不一致 → 统一 id。
- 只放了 \`theme.css\` 或 \`assets/\` 而没有 \`theme.json\` → 补上 \`theme.json\`。
`
