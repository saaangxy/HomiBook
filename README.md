<div align="center">

# 🏠 HomiBook 家庭记账本

前后端分离的家庭记账应用，内置 AI 记账助手，支持自然语言记账、账单导入、支出分析与联网搜索。提供 Web 端与移动端（iOS / Android）双客户端，数据互通。

<p align="center">
  <img alt="release" src="https://img.shields.io/github/v/release/saaangxy/HomiBook" />
  <img alt="license" src="https://img.shields.io/github/license/saaangxy/HomiBook" />
  <img alt="last-commit" src="https://img.shields.io/github/last-commit/saaangxy/HomiBook" />
  <img alt="stars" src="https://img.shields.io/github/stars/saaangxy/HomiBook" />
  <img alt="docker-pulls" src="https://img.shields.io/docker/pulls/saaangxy/homibook" />
</p>

<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.x-blue" />
  <img alt="React" src="https://img.shields.io/badge/React-19-blue" />
  <img alt="React Native" src="https://img.shields.io/badge/React%20Native-Expo-blue" />
  <img alt="Fastify" src="https://img.shields.io/badge/Fastify-5-blue" />
  <img alt="Prisma" src="https://img.shields.io/badge/Prisma-7-blue" />
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind%20CSS-4-blue" />
  <img alt="SQLite/MySQL/PostgreSQL" src="https://img.shields.io/badge/DB-SQLite%20%7C%20MySQL%20%7C%20PostgreSQL-green" />
</p>

<p align="center">
  🔗 项目主页：<a href="https://saaangxy.github.io/HomiBook/">https://saaangxy.github.io/HomiBook/</a>
</p>

</div>

---

## 🌐 在线演示

体验地址：**https://homibook-demo.onrender.com**

| 账号      | 密码         |
|---------|------------|
| `admin` | `Ad123456` |

> 演示站为免费实例，SQLite 数据为临时存储，重启后重置；首次访问加载稍慢属正常现象。

---

## ✨ 功能特点

- 📊 **流水管理**：记录收入与支出，支持多账户、多分类、标签、备注与附件；内置**重复流水检测与合并**
- 📅 **流水日历**：日历视图直观展示每日收支
- 📈 **统计分析**：多维度的收支统计、分类占比与趋势变化，并给出**财务健康度**评估
- 🎯 **预算管理**：设定预算，实时监控支出进度
- 🔁 **固定收支**：周期性的收入/支出自动生成，省去重复记账；支持**贷款还款计划**（等额本息 / 等额本金）
- 📚 **多账本管理**：多个账本分类整理不同用途的账目
- 👪 **多人协作**：家庭成员共享账本，支持管理员与成员角色
- 🏦 **多账户管理**：现金、银行卡、微信、支付宝等账户统一管理，支持**多币种**与余额手动维护（指定时间点后按流水重算）
- 💾 **备份与迁移**：账本数据完整备份导出 / 导入，支持按模块迁移，换库或迁移服务器不丢数据
- 🤖 **AI 记账助手**：智能财务管理
  - 🗣 自然语言记账：说一句话即可生成一笔流水
  - 📥 账单导入：支付宝 / 微信 / 京东账单一键导入，AI 自动分类
  - 🔍 联网搜索：支持 Bing / 百度 / Google 切换
  - 🌐 网页内容读取：Puppeteer 抓取网页内容辅助分析
  - 💬 问答交互：回答财务与记账相关的问题
  - 🧠 AI 记忆：记住你的记账偏好与习惯，越用越顺手
  - 🖼 图片理解：小票 / 截图识别入账（OCR），并记住看过的图片内容，后续追问不必重传
  - ✏️ 多分支对话：编辑或重试消息会生成可切换的版本，旧版本随时回看
  - 🧩 导入映射：支付宝 / 微信的原始分类名与账户名自动映射到系统分类 / 账户，规则可维护
  - 🗜 长对话压缩：会话很长时自动压缩历史，保持流畅并节省 token
  - 🛡 操作前确认：批量创建 / 修改 / 删除等敏感操作先给出预览卡片，看清影响范围再执行
- 📱 **移动端**（React Native / Expo）
  - 与 Web 端功能对齐：流水、日历、统计、预算、固定收支、多账户、多账本、成员管理一应俱全
  - 📷 拍照记账：拍照或从相册选图，多模态模型直接读图记账
  - 💬 短信 / 通知自动记账（Android）：读取银行与支付短信、通知，规则 + AI 双通道抽取后自动入账，并做去重
  - 📤 系统分享直达 AI：从其他应用分享图片给 HomiBook，自动上传并进入 AI 对话
  - ⚡ 记一笔悬浮按钮：首页快捷记一笔，随手记账不打断浏览
  - 🎨 主题系统：浅色 / 深色 / 手工记账本 / 旧式电报机 / 植物记账簿 / 糖果铺 / 原色构成，双端同步切换
  - 🔗 自托管连接：App 内配置服务器地址，连接自己部署的 HomiBook 后端，数据与 Web 端互通
- 🎨 **多主题**：深色 / 浅色 / 跟随系统
- 🔄 **版本更新提示**：设置 → 关于中可一键检查 GitHub Release 是否有新版本

## 📸 页面预览

<a href="screenshots/home.png"><img src="screenshots/home.png" alt="首页" width="400" /></a>
<a href="screenshots/stats.png"><img src="screenshots/stats.png" alt="统计分析" width="400" /></a>

<a href="screenshots/calendar.png"><img src="screenshots/calendar.png" alt="流水日历" width="400" /></a>
<a href="screenshots/records.png"><img src="screenshots/records.png" alt="流水管理" width="400" /></a>

<a href="screenshots/ai-assistant.png"><img src="screenshots/ai-assistant.png" alt="AI 记账助手" width="400" /></a>

## 🛠 技术栈

| 端      | 技术                                                                                             |
|--------|------------------------------------------------------------------------------------------------|
| 后端     | Node.js + TypeScript (ESM)、Fastify 5、Prisma 7、Zod                                              |
| Web 前端 | React 19 + TypeScript、Vite、Shadcn/ui、Tailwind CSS 4、React Router DOM 7、Zustand、TanStack Query  |
| 移动端    | React Native 0.86 + Expo 57（expo-router）、NativeWind、Reanimated、Zustand，共享 `@homibook/core` 业务包 |
| AI     | AI SDK、工具调用、Puppeteer 网页抓取                                                                     |
| 数据库    | SQLite / MySQL / PostgreSQL（环境变量切换）                                                            |
| 部署     | 单容器镜像（Fastify 托管前端静态文件）、Docker Compose、CI/CD 自动构建                                              |

## 📂 目录结构

```
homibook/
├── backend/            # Fastify + Prisma 后端
│   ├── prisma/         # schema.prisma（SQLite 主 schema）+ 多库生成脚本
│   └── src/            # 路由、服务、AI 工具
├── frontend/           # React + Vite 前端
├── mobile/             # React Native (Expo) 移动端
│   └── src/            # expo-router 页面、组件、主题、stores
├── packages/core/      # @homibook/core 双端共享业务包（导入解析、财务健康、AI 协议）
├── docs/               # 文档（开发指南、部署指南等）
├── screenshots/        # README 页面截图
├── example/            # 账单导入示例文件
├── docker-compose.yml  # 单容器部署编排
├── Dockerfile          # 单容器镜像构建
├── .env.example        # 部署环境变量模板
├── render.yaml         # Render 演示站配置
└── .gitlab-ci.yml      # GitLab → GitHub 同步
```

## 🚀 快速开始

### 本地开发

需要 Node.js 22+。

```bash
# 1. 后端（端口 3002）
cd backend
npm install
npm run dev

# 2. 前端（Vite 默认端口 5173，/api 自动代理到后端 3002）
cd frontend
yarn install
yarn dev
```

打开 http://localhost:5173 即可。

```bash
# 3. 移动端（可选，需先启动后端；Expo 默认端口 8081）
cd mobile
npm install
npm start          # 扫码在 Expo Go 中运行，或 -a / -i 启动模拟器
```

启动后在 App「服务器设置」中填入后端地址（本机开发可用局域网 IP，如 `http://192.168.x.x:3002`）。

### Docker 部署

```bash
cp .env.example .env   # 修改端口、JWT 密钥、数据库类型
docker compose up -d   # 默认使用 DockerHub 预构建镜像
```

也可改用 GitHub Container Registry 镜像（内容相同，国内通常更快）：

```bash
IMAGE_REPO=ghcr.io/saaangxy/homibook docker compose up -d
```

访问 http://\<服务器IP\>:8080 即可。

> 备份快照保存在容器 `/app/backups`，compose 已挂载 `homibook-backups` 卷；可用 `BACKUP_DIR` 覆盖目录。请勿删除该卷，否则手动/定时备份会丢失。

> 更详细的部署方式（MySQL/PostgreSQL、Render、CI/CD）见 **[部署指南](docs/deployment.md)**

## 🤖 AI 记账助手

- 在「设置 → AI 助手」中配置模型供应商（支持 OpenAI / DeepSeek / Anthropic 等兼容协议）
- 在「设置 → API 密钥」中配置密钥
- **配置按账号隔离**：每位家庭成员用自己的模型与密钥，互不影响
- 支持联网搜索（Bing / 百度 / Google 可切换）、网页内容读取
- 支持支付宝 / 微信 / 京东账单导入后由 AI 自动分类，并可保存分类 / 账户映射规则供后续导入复用
- 支持小票 OCR 识别与图片内容理解（多模态），图片进入会话后会被记住，后续追问无需重传

## 📥 账单导出与导入指南

导入分两步：**先在原 App 里申请导出**，再**把收到的文件传给 HomiBook**。三种来源的支持情况：

| 来源  | 支持格式 | HomiBook 的处理            |
|-----|------|-------------------------|
| 支付宝 | CSV  | 自动识别 GBK 编码、自动跳过表头前的说明行 |
| 微信  | xlsx | 需先自行解压（官方导出为加密压缩包）      |
| 京东  | CSV  | 同支付宝                    |
| 其他  | CSV  | 需手动配置列映射                |

### 导出前须知

- 账单会发送到你填写的**邮箱**，务必填写正确，否则收不到文件与解压密码；
- 微信、支付宝导出的是**加密压缩包**，解压密码是随机的，导出成功后由 App 或微信支付公众号推送告知，注意查收；
- 支付宝导出的 CSV 为 **GB2312 / GBK 编码**，用表格软件直接打开可能乱码（HomiBook 会自动识别编码，无需手动转码）；
- 单次导出的时间范围有限制，跨度较长的可分段导出后多次导入；
- 单文件建议不超过 **10MB**，超出可拆分后分批导入。

### 支付宝

1. 打开支付宝 → 右下角「我的」→「账单」
2. 右上角「•••」→「开具交易流水证明」（部分版本显示为「导出账单」）
3. 用途选择 **「用于个人对账」**，点击申请
4. 选择时间范围、填写接收邮箱，完成验证后提交
5. 收到邮件后下载附件并解压（密码见导出成功后的提示）

> ⚠️ 不要选「用于材料证明」，那份带章文件无法导入；HomiBook 需要的是「用于个人对账」导出的明细。

### 微信

1. 打开微信 → 右下角「我」→「服务」→「钱包」→「账单」
2. 右上角「常见问题」→「下载账单」
3. 用途选择 **「用于个人对账」**（导出 Excel，可直接导入）
4. 选择时间区间，填写接收邮箱
5. 几分钟后邮箱收到加密压缩包；解压密码会通过 **微信支付公众号** 的「电子证明发送成功通知」单独发送
6. 解压得到 xlsx 文件后再导入（HomiBook 不支持直接上传压缩包）

> 若导出的不是 Excel（例如带章证明材料），请改选「用于个人对账」重新导出。

### 京东

1. 打开京东金融 App → 「我的账单」
2. 右上角「•••」→「账单导出」
3. 选择时间范围后提交，按页面提示获取文件

### 导入到 HomiBook

| 入口    | 位置                                       |
|-------|------------------------------------------|
| Web 端 | 流水页顶部「导入」按钮，按向导选择来源、上传文件、确认预览            |
| AI 助手 | 对话输入框的「导入账单」下拉，选择支付宝 / 微信 / 京东后由 AI 自动分类 |
| 移动端   | 记录页「导入」入口，或 AI 助手页的「导入账单」                |

导入前会先弹出**预览卡片**，可修改分类 / 账户映射、按条件筛选、指定归属人，确认后才写入；映射规则会被保存，后续导入同名字段自动命中。

## 📚 更多文档

| 文档                          | 说明                                           |
|-----------------------------|----------------------------------------------|
| [开发指南](docs/development.md) | 本地启动、数据库切换（SQLite/MySQL/PostgreSQL）、DDL 迁移规范 |
| [部署指南](docs/deployment.md)  | Docker 单容器部署、环境变量、MySQL/PostgreSQL、升级回滚      |
| `docs/agents/`              | Agent 协作规范（Issue 追踪、标签、领域模型）                 |

## 🤝 贡献

欢迎任何形式的贡献！流程：

1. Fork 本仓库
2. 创建功能分支（`git checkout -b feature/AmazingFeature`）
3. 提交修改（`git commit -m 'Add some AmazingFeature'`）
4. 推送分支（`git push origin feature/AmazingFeature`）
5. 发起 Pull Request

## 📄 许可证

本项目采用 GPL-3.0-or-later 许可证（因集成 GPL-3.0 的 TinyASR 语音识别库）- 详情请参阅 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 文件。

## 💬 交流群

有问题或建议，欢迎加入 QQ 交流群：

[<img src="screenshots/qq-group-qrcode.jpg" alt="HomiBook QQ 交流群" width="240" />](screenshots/qq-group-qrcode.jpg)

## 🔗 相关链接

- [官网](https://saaangxy.github.io/HomiBook/)
- [在线演示](https://homibook-demo.onrender.com)
- [GitHub 仓库](https://github.com/saaangxy/HomiBook)
- [DockerHub 镜像](https://hub.docker.com/repository/docker/saaangxy/homibook)
- [问题反馈](https://github.com/saaangxy/HomiBook/issues)

---

*HomiBook - 让记账更简单，家庭财务更清晰！*
