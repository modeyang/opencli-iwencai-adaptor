# 源码布局

这里是本仓库维护的 OpenCLI 适配器源码。每个站点目录对应一个 OpenCLI site，文件中的 cli({...}) 注册该站点的子命令。

## 目录

- _shared/site-auth.js：复用 whoami / login 的站点认证流程。
- iwencai/：问财 AI 对话、选股、搜索和投研库。
- robo/：Datayes Robo 研报和信息流。
- guba/：东方财富股吧和话题。
- mastersgo/：超级挖掘机投研分析。
- glados/：GLaDOS 签到。
- workbuddy/：WorkBuddy 签到。
- adapters.json：同步清单、命令目录和未实现模板记录。

所有实现直接位于对应的站点目录，src/ 根目录只保留 adapters.json 和本目录说明。

## 同步与验证

```bash
npm run sync
npm run sync:check
npm run validate
```

默认同步到 ~/.opencli/clis/。也可以指定目标目录：

```bash
node scripts/sync-adapters.mjs --target /path/to/opencli/clis
```

同步脚本根据源文件 SHA-256 判断变更，只处理 adapters.json 中列出的已实现适配器，不会同步空模板或覆盖官方适配器。
