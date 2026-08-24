# AGENTS.md — opencli-private-adapters

这是个人 OpenCLI 适配器仓库。修改代码前先阅读本文件和 README.md。

## 源码约定

- 真实源码按站点放在 src/<site>/，不要再把新业务代码直接放到 src/ 根目录。
- src/adapters.json 是同步清单和命令目录；新增或删除适配器文件时必须同步更新它。
- src/_shared/site-auth.js 是共享认证实现，只有确认需要改变所有站点认证行为时才修改。
- src/ 根目录不放站点业务文件；所有实现必须放在对应的 src/<site>/ 目录。
- 不要把本机 ~/.opencli/cache/、Cookie、Token、浏览器 Profile 或桌面应用登录文件提交到仓库。

## 开发流程

    npm run validate
    npm run sync
    npm run sync:check

默认部署目标为 ~/.opencli/clis/。不建议手工修改部署副本；如果发现线上副本和仓库不一致，先将差异复制回源码、审阅后再运行 npm run sync。

## OpenCLI 规则

- 使用 cli({...}) 注册命令；site 字段必须与目录名一致。
- 每个命令声明 access、domain、strategy、browser、args 和 columns。
- 优先选择 Strategy.PUBLIC 或 Strategy.COOKIE + API，不要无必要地驱动完整 SPA。
- 需要页面交互时只使用 OpenCLI 支持的 page API：goto、wait、evaluate、click、keys。
- 不要使用不存在的 page.type、page.fill、page.select、page.screenshot 或 page.$eval。
- page.evaluate 中的代码要注意模板字符串、换行和正则转义；优先使用清晰的字符串方法。
- 参数错误使用 typed error；不要静默返回错误数据。
- 输出字段保持稳定，长文本需要合理截断，避免污染其他历史页面内容。

## 认证与安全

- 问财等浏览器适配器复用已登录 Chrome Cookie，不要把 Cookie 写入代码或日志。
- WorkBuddy 只读取本机登录态，Token 不得输出、持久化或写入错误信息。
- GLaDOS、Robo、股吧和超级挖掘机的登录态由 OpenCLI 浏览器 Profile 管理。
- 不要提交任何 .env、Token、Cookie、截图或缓存文件。

## 验证要求

最少执行：

    npm run validate
    npm run sync:check

涉及某个站点时，还应执行对应命令的 OpenCLI 校验，例如：

    opencli validate iwencai/chat
    opencli validate robo/report
    opencli validate guba/stock-list

需要真实登录态的命令只在用户明确要求时做在线冒烟测试；优先先做语法、manifest 和部署一致性检查。

## 变更范围

- 不要修改 /opt/homebrew/lib/node_modules/@jackwener/opencli/ 中的官方源码来实现本项目功能。
- 不要把官方 OpenCLI 适配器复制进本项目，除非它被明确改造并登记为私有版本。
- 每次新增命令都要在 README 的命令目录和 src/adapters.json 中留下可追踪记录。
