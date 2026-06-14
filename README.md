# opencli-iwencai-adaptor

[同花顺问财 (iwencai.com)](https://www.iwencai.com) 的 [opencli](https://github.com/jackwener/opencli) 适配器集合，4 个命令模块覆盖 AI 对话、AI 选股、AI 搜索、投研库。

## 安装

```bash
# 将适配器文件复制到 opencli 目录
cp src/*.js ~/.opencli/clis/iwencai/

# 验证安装
opencli validate iwencai/chat iwencai/screener iwencai/search iwencai/investment-square
```

**前置条件**：
- 安装 [opencli](https://github.com/jackwener/opencli)
- Chrome 浏览器中登录 [www.iwencai.com](https://www.iwencai.com)（适配器复用浏览器 Cookie）

## 适配器概览

| 适配器 | 文件 | 策略 | 说明 |
|--------|------|------|------|
| AI 对话 | `chat.js` | Strategy.UI + COOKIE | 自然语言问答、历史会话管理 |
| AI 选股 | `screener.js` | Strategy.UI | 条件选股，表格数据提取 |
| AI 搜索 | `search.js` | Strategy.UI | 新闻/公告/研报/董秘问答检索 |
| 投研库 | `investment-square.js` | Strategy.COOKIE | 主题板块、文章浏览、关注管理 |

## 快速参考

### 历史会话
```bash
opencli iwencai history --size 20                     # 列出最近 20 条
opencli iwencai history --search "茅台"                # 按标题搜索
opencli iwencai history --group 7days                  # 按分组筛选
opencli iwencai history --delete <SESSION_ID>          # 删除会话
```

### AI 对话
```bash
opencli iwencai chat "今日大盘走势"                    # 新问题
opencli iwencai chat --list                            # 查看当前会话
opencli iwencai chat --resume <SID>                    # 查看历史内容
opencli iwencai chat --resume <SID> "继续分析"          # 恢复并追问
```

### AI 选股
```bash
opencli iwencai screener "市盈率<20 营收增长率>30%"
opencli iwencai screener "今日主力净流入前20"
```

### AI 搜索
```bash
opencli iwencai search "新能源政策" --scope 研报
opencli iwencai search "茅台公告" --scope 公告
```

### 投研库
```bash
opencli iwencai topics --type featured                  # 精选板块
opencli iwencai topics --type subscribed                # 我的关注
opencli iwencai articles --topic "CPO概念" --days 7    # 最近 7 天文章
opencli iwencai article --id 677354350 --view full      # 文章详情
opencli iwencai follow --topic "液冷服务器" --action subscribe
```

## 技术要点

### 投研库 — REST API 直调

投研库使用 `Strategy.COOKIE` 模式，通过 `page.goto('/robots.txt')` 轻量导航注入 Cookie 后直接调用 REST API，比完整 SPA 页面加载快 10 倍。

| API 路径 | 用途 |
|----------|------|
| `GET .../v1/choice/get/` | 精选板块 |
| `GET .../v1/page/` | 其他板块（分页） |
| `GET .../v2/subscribe/page/` | 我的关注 |
| `GET .../v1/content/page/` | 板块文章 |
| `GET .../v1/detail/get/` | 文章详情 |
| `GET .../v1/subscribe/` | 关注板块 |
| `GET .../v1/unsubscribe/` | 取消关注 |

### 历史会话 API

三页（chat/screener/search）共享同一套历史会话 API，`history` 命令无需完整页面加载。

| API | 方法 | 用途 |
|-----|------|------|
| `/gateway/aime/robotdata/user_session/scroll` | GET | 会话列表 |
| `/gateway/aime/robotdata/user_session/get` | GET | 会话元数据 |
| `/gateway/aime/robotdata/user_session/delete` | POST | 删除会话 |

### 板块缓存

投研库内置板块名→subId 缓存（`~/.opencli/cache/iwencai-topics.json`），24h TTL，支持模糊匹配（精确 > 前缀 > 包含）。首次使用 `--topic` 时自动建立。

## 性能

| 命令 | 耗时 |
|------|------|
| `history` | ~3s |
| `chat --resume`（仅查看） | ~3s |
| `chat`"新问题" | ~10-30s（含 AI 生成） |
| `screener` | ~6s |
| `search` | ~5s |
| `articles --topic` | ~3s |
| `articles --topic --days 30` | ~6s |

## License

MIT
