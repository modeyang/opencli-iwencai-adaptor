# AGENTS.md — opencli-iwencai-adaptor

面向 AI 编码助手的项目指南。在修改任何适配器代码前，请先阅读本节。

## 项目架构

```
opencli-iwencai-adaptor/
├── AGENTS.md         ← 本文件
├── README.md         ← 用户文档
└── src/
    ├── chat.js              # AI 对话 + 历史会话管理
    ├── screener.js          # AI 选股
    ├── search.js            # AI 搜索
    └── investment-square.js # 投研库（板块/文章/关注）
```

适配器安装在 `~/.opencli/clis/iwencai/`，由 opencli 框架自动加载。每个 `.js` 文件中通过 `cli({...})` 注册命令。

## 快速修改流程

```bash
# 1. 修改 src/ 下的文件
# 2. 复制到 opencli 目录
cp src/chat.js ~/.opencli/clis/iwencai/

# 3. 验证语法
opencli validate iwencai/chat

# 4. 测试
opencli iwencai chat "测试问题" -f json
```

验证失败时，`--trace retain-on-failure` 会留下 headful 浏览器窗口便于人工排查。

## 适配器模式分类

### Strategy.COOKIE（零 UI 交互）— 投资研库、history 命令
- 导航到轻量页面（`/robots.txt`）仅注入 Cookie
- 通过 `page.evaluate(() => fetch(url, {credentials:'include'}))` 调 REST API
- **不要**导航到 SPA 完整页面（代价 ~15s）
- Cookie 来自 Chrome 本地用户数据，无需手动传 Cookie

### Strategy.UI（DOM 驱动）— chat/screener/search 的主体
- 导航到完整 SPA 页面（`page.goto(url, {settleMs: 2000})`）
- 输入通过 `page.evaluate()` 注入 DOM 事件（**无** `page.type()` API）
- 等待内容通过 `page.wait({selector})` 或轮询 `evaluate`
- `settleMs: 2000` 足够，因为各命令都有 selector wait 兜底

## opencli page API 限制

opencli 框架的 page 对象**只支持**以下方法：

| 方法 | 用途 | 注意 |
|------|------|------|
| `page.goto(url, opts)` | 导航 | opts: `{settleMs}` 控制等待毫秒数 |
| `page.wait(sec)` | 等待 N 秒 | 支持 `{selector, timeout}` 形式 |
| `page.evaluate(code)` | 执行 JS | 返回值会序列化为 JSON |
| `page.click(sel)` | 点击 | 支持 `{text, timeout}` 选择器 |
| `page.keys(text)` | 键盘输入 | 已通过 evaluate 模拟，尽量不用 |

**不支持的 API**（不要使用）：
- `page.type()` — 使用 `evaluate()` 设置 value + dispatchEvent
- `page.fill()` — 同上
- `page.select()` — 使用 evaluate 操作 select 元素
- `page.screenshot()` — 不支持
- `page.$eval()` — 使用 `page.evaluate()`

## 关键技术挑战与解决方案

### 1. contenteditable div 输入（chat.js）

问财的输入框是 `<div contenteditable="true">`，不是 `<input>` 或 `<textarea>`。不能设置 value 属性，必须：
```javascript
input.innerHTML = '';           // 清空
const p = document.createElement('p');
p.textContent = text;
input.appendChild(p);           // 写入
input.dispatchEvent(new Event('input', {bubbles: true}));
// 模拟 Enter 键发送
input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', ...}));
```

### 2. 流式 AI 回复采集（chat.js）

AI 回复通过 SSE/WebSocket 流式渲染到 `#aime-chat`。需轮询 DOM 检测：
- **段落计数法**：提问前记录 p 标签数量，polling 时检测是否新增
- **尾部切片**：`allPs.slice(-30)` 避免恢复会话时旧历史污染
- **自适应间隔**：增长中 1s/次，稳定后 2s/次（20s 超时）
- **生成状态检测**：检查 "停止生成" 按钮是否可见来判断 AI 是否在生成
- **稳定检测**：内容长度连续 3 次不变 + 停止生成 → 退出；连续 5 次不变 → 强制退出

### 3. 无表头的表格提取（screener.js）

选股结果表格无 `<thead>`、`<th>` 语义元素。当前使用**硬编码列名**：
```
序号, □, 股票代码, 股票名称, 现价, 涨跌幅, 市盈率(静态), 市盈率(动态), 
市盈率(TTM), 市净率, 总市值, 每股收益, 营业总收入, 归属净利润, 
扣非净利润, 量比/换手率, 所属行业, 市盈率, 毛利率
```
逐 `<td>` cell 按列数取模拼接。如果用户自定义了选股列会不匹配。

### 4. evaluate 字符串中的 JS 转义

`page.evaluate(code)` 的 code 如果在 JS 模板字符串中编写，需要注意：
- `\\n` → 在 evaluate 中变成 `\n`
- 正则表达式 `/pattern/` 可能在字符串拼接中出错
- 优先用字符串方法（indexOf、includes、replace）替代正则

## 页面 DOM 结构速查

### 历史会话 API（三页共享）

sidebar 中的 `.history-query-list` 包含 `.history-query-item`，三页共享 REST API：
```
GET  /gateway/aime/robotdata/user_session/scroll?page_size=N
     返回: [{session_id, title, last_update_time, group_desc}]
GET  /gateway/aime/robotdata/user_session/get?session_id=X
POST /gateway/aime/robotdata/user_session/delete  body: {session_id}
POST /gateway/aime/robotdata/dialog_record/v2/sync_by_user
```

### 投研库 REST API（全部在 /gateway/iwc-web-business-center/ 下）

| 路径 | 用途 | 关键参数 |
|------|------|----------|
| `news/themes/v1/choice/get/` | 精选板块 | — |
| `news/themes/v1/page/` | 其他板块 | page, size, type=other |
| `news/themes/v2/subscribe/page/` | 我的关注 | page, size |
| `news/themes/v1/content/page/` | 板块文章 | streamId(必填), page, size |
| `news/themes/v1/detail/get/` | 文章详情 | uniqueId, type |
| `news/themes/v1/subscribe/` | 关注 | subId |
| `news/themes/v1/unsubscribe/` | 取消关注 | subId |

### 关键 DOM 选择器

| 页面 | 选择器 | 用途 |
|------|--------|------|
| chat | `#aime-chat` | 聊天容器 |
| chat | `#footInput [contenteditable="true"]` | 输入框 |
| chat | `.history-query-item .history-query` | 侧边栏历史 |
| screener | `#searchInput` | 输入框 |
| screener | `.iwc-table-wrapper table` | 结果表 |
| search | `#search-input` | 输入框 |
| search | `.result-item` / `.news-item` | 搜索结果 |

## 缓存系统

### 板块名缓存（investment-square.js）

- **位置**: `~/.opencli/cache/iwencai-topics.json`
- **TTL**: 24h（加载时自动检查并过期）
- **结构**: `{updated_at, topics: {name: {subId, themeId, streamId, tabs[], followers, description}}}`
- **建立**: 首次使用 `--topic` 时自动批量并行拉取三类数据（精选 + 其他分页 + 我的关注）
- **刷新**: `--refresh` 或 24h 自然过期
- **模糊匹配**: 精确匹配 > 前缀匹配（"液冷"→"液冷服务器"）> 包含匹配
- **streamId 预存**: 缓存建立时从每个板块的订阅数据中提取第一个 tab 的 streamId

### 关键函数速查

| 函数 | 文件 | 用途 |
|------|------|------|
| `iwencaiFetch(page, path, opts)` | investment-square.js | 单次 API 调用 |
| `iwencaiFetchBatch(page, requests)` | investment-square.js | 批量并行 API 调用 |
| `rawFetch(page, url)` | investment-square.js | 原生 fetch |
| `ensureNav(page)` | investment-square.js | 导航到 /robots.txt（复用） |
| `fetchAllTopics(page)` | investment-square.js | 拉取全部板块数据 |
| `lookupTopic(cache, name)` | investment-square.js | 模糊匹配板块名 |
| `resolveTopic(page, kwargs)` | investment-square.js | 解析 --topic 或 --sub-id |
| `fetchArticlesByDays(page, streamId, days)` | investment-square.js | 分页拉取 + cutoff 过滤 |
| `buildNewsUrl(uniqueId, ts)` | investment-square.js | 同花顺快讯 URL 回退 |
| `loadCacheFromDisk()` | investment-square.js | 磁盘读缓存 |
| `saveCacheToDisk(cache)` | investment-square.js | 磁盘写缓存 |

## 性能基准

| 命令 | 模式 | 耗时 | 优化方式 |
|------|------|------|----------|
| `history --size 30` | COOKIE | ~3s | 轻量导航 + REST API |
| `chat --resume SID` | UI+COOKIE | ~3s | 直链导航 + DOM 提取 |
| `chat "新问题"` | UI | 10-30s | AI 生成时间不可控 |
| `screener` | UI | ~6s | settleMs 降至 2000 |
| `search` | UI | ~5s | settleMs 降至 2000 |
| `articles --topic` | COOKIE | ~3s | 轻量导航 + 缓存命中 |
| `articles --topic --days 30` | COOKIE | ~6s | 批量并行翻页 |
| `article --id N` | COOKIE | ~3s | 单次 API |
| `topics` | COOKIE | ~3s | 批量并行 |

## 新增命令 checklist

向现有适配器添加新命令时，遵循以下步骤：

1. **参数名检查**: 确保 `--format`、`--output`、`--site` 等不与 opencli 全局标志冲突（如已冲突 → 需改名，如 `--format`→`--view`）
2. **导航策略**: 能用 COOKIE+REST API 就不要用 UI；能用 `/robots.txt` 就不要用完整 SPA
3. **错误处理**: 用 `new CliError('CODE', 'message', 'hint')`，框架自动格式化
4. **columns 定义**: 每个命令声明输出列，框架据此生成 table/json 输出
5. **验证**: `opencli validate iwencai/<name>` 必须 PASS
6. **手动测试**: 至少覆盖 cache hit/miss、空结果、异常参数

## 已知限制与后续方向

### chat 相关
- [ ] `--rename SID "新标题"` — 重命名会话（DOM 中有编辑按钮）
- [ ] 聊天结果内容缓存，避免相同问题重复请求
- [ ] `--group` 筛选器完善（当前仅实现了 7days/30days/earlier 的字符串映射）

### screener 相关
- [ ] **动态列头提取**（当前是硬编码，用户自定义列会错位）— 需分析 iwc-table-wrapper 的 DOM 结构是否有隐藏的列头数据
- [ ] `--columns` 参数允许用户指定关注的列
- [ ] 分页支持 `--page N`

### search 相关
- [ ] 结果噪声过滤（如页面推荐内容被误抓取）
- [ ] `--scope` 参数完善（研报/公告/新闻/董秘问答 四种 scope 的 URL 参数可能不同）

### investment-square 相关
- [ ] `articles --tab` — 支持板块下非默认 tab 选择（缓存已存储 `tabs[]`）
- [ ] `article` 内容缓存，避免重复拉取同一篇文章
- [ ] `topics --search` 本地模糊搜索（80 个板块，无需额外 API）
- [ ] `articles --sort` 按时间/热度排序

### 框架级优化机会
- [ ] 投研库的 `ensureNav()` 可提取为公共工具函数（三个 COOKIE 策略命令共用）
- [ ] 历史会话 API 可封装为公共模块（chat/screener/search 三页共用）
- [ ] `iwencaiFetchBatch` 可支持更多并行请求（当前无限制，实际受浏览器连接池限制）

## 相关资源

- opencli 框架文档: `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md` 中的 opencli 部分
- 适配器参考实现: opencli 自带 `twitter/quote.js`
- 问财 credentials: 依赖 Chrome 的已登录 Cookie，无需手动配置
- 本项目 handoff: `~/agent_tech/wiki/projects/opencli/handoff-iwencai-adaptor.md`
