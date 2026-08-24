# opencli-private-adapters

本项目维护一组个人开发、可复用的 OpenCLI 站点适配器。它们把已登录的网页、站点 REST API、本地桌面应用登录态或公开页面，封装成可被人类和 AI Agent 调用的 CLI 子命令。

## 项目范围

当前仓库同步了本机 ~/.opencli/clis/ 中已经实现的私有适配器，共 32 个业务子命令，覆盖：

- 同花顺问财：AI 对话、AI 选股、AI 搜索、投研库。
- Datayes Robo：研报分类、搜索、详情、情绪和信息流。
- 东方财富股吧：个股帖子、话题、热帖、搜索和情绪看板。
- 超级挖掘机：提交投研材料分析、导出报告。
- GLaDOS：每日签到。
- WorkBuddy：Buddy 加油站每日签到。

源码按站点拆分，清单位于 src/adapters.json。

## 目录结构

```text
opencli-private-adapters/
├── README.md                    # 用户说明、命令目录和部署方式
├── AGENTS.md                    # AI 编码助手开发约定
├── package.json                 # 同步、校验脚本
├── scripts/
│   ├── sync-adapters.mjs        # 源码 → ~/.opencli/clis 的同步器
│   └── validate-adapters.mjs    # manifest 文件存在性和 Node 语法校验
└── src/
    ├── adapters.json            # 站点、文件、子命令清单
    ├── README.md                # 源码布局说明
    ├── _shared/
    │   └── site-auth.js         # whoami/login 共享认证流程
    ├── iwencai/                 # 问财适配器
    ├── robo/                    # Datayes Robo 适配器
    ├── guba/                    # 东方财富股吧适配器
    ├── mastersgo/               # 超级挖掘机适配器
    ├── glados/                  # GLaDOS 适配器
    └── workbuddy/               # WorkBuddy 适配器
```

源码严格按站点目录组织，所有已实现适配器直接位于对应的 src/<site>/ 目录。

## 命令目录

### 问财 iwencai

| 命令 | 文件 | 作用 |
|---|---|---|
| whoami / login | src/iwencai/auth.js | 检查登录状态、打开登录流程 |
| history / chat | src/iwencai/chat.js | 历史会话、AI 对话和恢复会话 |
| screener | src/iwencai/screener.js | 自然语言条件选股 |
| search | src/iwencai/search.js | 搜索新闻、公告、研报、董秘问答 |
| topics / articles / article / follow | src/iwencai/investment-square.js | 板块、文章、详情和关注管理 |

示例：

    opencli iwencai whoami
    opencli iwencai chat "分析一下今日市场热点"
    opencli iwencai screener "市盈率小于20且营收增长率大于30%的科技股"
    opencli iwencai search "新能源政策" --scope 研报
    opencli iwencai articles --topic "CPO概念" --days 7

### Robo robo

| 文件 | 子命令 |
|---|---|
| src/robo/report.js | types、search、detail、sentiment、hot |
| src/robo/feed.js | list、item、find、columns、watch |

### 股吧 guba

| 文件 | 子命令 |
|---|---|
| src/guba/stock.js | stock-list、stock-post、stock-sentiment |
| src/guba/topic.js | topic-list、topic-feed |
| src/guba/homepage.js | homepage-hot |
| src/guba/search.js | search、search-hot |

### 其他站点

| 站点 | 文件 | 子命令 |
|---|---|---|
| mastersgo | src/mastersgo/analyze.js | analyze |
| mastersgo | src/mastersgo/export.js | export |
| glados | src/glados/checkin.js | checkin |
| workbuddy | src/workbuddy/checkin.js | checkin |

## 安装与同步

前置条件：

1. 安装 Node.js 20+ 和 OpenCLI。
2. 按站点要求在 Chrome 或桌面应用中完成登录。
3. 确认 OpenCLI 使用的浏览器 Profile 或本地登录态可用。

从仓库同步到默认 OpenCLI 本地目录：

    npm run sync

检查是否存在未同步文件，但不写入：

    npm run sync:check

校验所有清单源码存在且通过 Node 语法检查：

    npm run validate

指定其他 OpenCLI 目录：

    node scripts/sync-adapters.mjs --target /path/to/opencli/clis

同步器以源文件 SHA-256 比较内容：

- 目标内容相同则跳过；
- 目标不存在或内容变化则复制；
- --check 只报告不同步项并返回非零状态；
- 只处理 src/adapters.json 中登记的适配器；
- 不会同步未实现模板，也不会覆盖 OpenCLI 官方适配器中的其他文件。

## 实现约定

### COOKIE + REST API

能直接调用接口的适配器优先使用轻量导航注入 Cookie，再在页面上下文中 fetch。问财和 Robo 的部分命令采用这种方式，避免加载完整 SPA。

### UI + DOM

需要页面交互的命令使用 OpenCLI page API，通过 goto、evaluate、click 和等待/轮询提取结果。问财 AI 对话、选股、搜索以及超级挖掘机分析属于这一类。

### LOCAL

本地桌面适配器只读取必要的本机登录态，并禁止输出 Token 原文。WorkBuddy 签到使用本地登录文件和官方 HTTP 接口，不依赖 Electron 页面。

### 输出与错误

- 每个命令必须声明 columns，保证 table、JSON 等输出模式稳定。
- 参数错误使用 OpenCLI typed errors，例如 ArgumentError 或 CliError。
- 登录失效使用 AuthRequiredError。
- 空结果、超时和请求失败需要给出可操作的错误提示。

## 尚未纳入的模板

本机目录中仍有以下 OpenCLI 生成模板，但它们没有实际抓取逻辑，因此没有同步到仓库：

- yhxs/search.js
- szlc/search.js
- baidu/search.js

它们已在 src/adapters.json 的 excludedTemplates 中记录，后续完成实现后再加入 manifest。

## License

MIT
