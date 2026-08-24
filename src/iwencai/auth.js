/**
 * 问财身份认证 — whoami / login 命令
 *
 * 使用 opencli 内置的 site-auth 框架实现：
 *   - opencli iwencai whoami  查看当前登录状态
 *   - opencli iwencai login   打开登录页，等待用户完成登录
 *
 * 认证方式：复用 Chrome 浏览器中已登录的问财 Cookie（同花顺 SSO）。
 * 通过调用 /gateway/aime/robotdata/user_session/scroll 接口验证鉴权。
 */
import { AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';
import { registerSiteAuthCommands } from '../_shared/site-auth.js';

const DOMAIN = 'www.iwencai.com';
const ROBOTS_URL = `https://${DOMAIN}/robots.txt`;
const CHECK_API = 'https://www.iwencai.com/gateway/aime/robotdata/user_session/scroll?page_size=1';

/**
 * 通过 REST API 轻量检查认证状态。
 * 导航到 robots.txt（不加载完整 SPA），然后在浏览器端 fetch API。
 *
 * 返回 { user_id, name } 形式的身份信息，或在未登录时抛出 AuthRequiredError。
 */
async function checkAuthViaAPI(page) {
  // 导航到轻量静态文件注入 Cookie
  await page.goto(ROBOTS_URL);

  const result = await page.evaluate(`(async () => {
    const res = await fetch(${JSON.stringify(CHECK_API)}, { credentials: 'include' });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    if (res.status === 401 || res.status === 403) {
      return { kind: 'auth', detail: '需要登录 — HTTP ' + res.status };
    }
    if (!res.ok) {
      return { kind: 'http', detail: 'HTTP ' + res.status + ': ' + text.slice(0, 100) };
    }
    if (!json || json.status_code !== 0) {
      return { kind: 'auth', detail: '需要登录 — 未获取到有效会话数据' };
    }
    return { ok: true };
  })()`);

  if (result?.kind === 'auth') {
    throw new AuthRequiredError(DOMAIN, result.detail);
  }
  if (result?.kind === 'http') {
    throw new CommandExecutionError(`问财认证检查失败: ${result.detail}`);
  }
  if (!result?.ok) {
    throw new CommandExecutionError(`问财认证检查返回异常: ${JSON.stringify(result)}`);
  }

  return { user_id: 'iwencai_user', name: '问财用户' };
}

registerSiteAuthCommands({
  site: 'iwencai',
  domain: DOMAIN,
  loginUrl: `https://${DOMAIN}`,
  columns: ['user_id', 'name'],

  /**
   * 快速检查：一次轻量 API 调用即可判断 cookie 是否有效。
   * 返回 { logged_in: boolean }。
   */
  quickCheck: async (page) => {
    try {
      await page.goto(ROBOTS_URL);
      const ok = await page.evaluate(`(async () => {
        const res = await fetch(${JSON.stringify(CHECK_API)}, { credentials: 'include' });
        return res.ok;
      })()`);
      return { logged_in: ok };
    } catch {
      return { logged_in: false };
    }
  },

  /**
   * 完整身份验证：调用 API 并提取用户信息。
   * 由 whoami 命令使用。
   */
  verify: async (page) => checkAuthViaAPI(page),

  /**
   * 登录轮询：等待用户在浏览器中完成登录。
   * 由 login 命令使用，登录完成前会持续抛出 AuthRequiredError，
   * 框架会自动等待后重试。
   */
  poll: async (page) => checkAuthViaAPI(page),
});
