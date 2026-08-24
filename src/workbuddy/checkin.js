import { cli, Strategy } from '@jackwener/opencli/registry';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// WorkBuddy v5.3.8+ 明文登录态（纯 Node 读取，无需 Electron）
const AUTH_FILE = path.join(
  os.homedir(),
  'Library', 'Application Support',
  'CodeBuddyExtension', 'Data', 'Public', 'auth',
  'workbuddy-desktop.info',
);
const API_BASE = 'https://copilot.tencent.com';

// 仅读取本机登录态，绝不输出 token 原文。
function readToken() {
  if (!fs.existsSync(AUTH_FILE)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    const token = j?.auth?.accessToken;
    if (typeof token === 'string' && token) {
      const acct = j?.account || {};
      const auth = j?.auth || {};
      return {
        token,
        uid: acct.uid != null ? String(acct.uid) : '',
        domain: auth.domain != null ? String(auth.domain) : '',
        enterpriseId: acct.enterpriseId != null ? String(acct.enterpriseId) : '',
      };
    }
  } catch { /* 解析失败交给上层处理 */ }
  return null;
}

// 逆向自 WorkBuddy 桌面端 buildHeaders：Bearer + X-User-Id 等。
function buildHeaders(cred) {
  const h = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': `Bearer ${cred.token}`,
  };
  if (cred.uid) h['X-User-Id'] = cred.uid;
  if (cred.domain) h['X-Domain'] = cred.domain;
  if (cred.enterpriseId) {
    h['X-Enterprise-Id'] = cred.enterpriseId;
    h['X-Tenant-Id'] = cred.enterpriseId;
  }
  return h;
}

async function postJSON(url, cred) {
  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(cred),
    body: '{}',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应交给上层判断 */ }
  return { status: res.status, json, text };
}

cli({
  site: 'workbuddy',
  name: 'checkin',
  description: '完成 WorkBuddy「Buddy 加油站」每日签到，领取通用积分（幂等：今日已签到则安全跳过）',
  access: 'write',
  example: 'opencli workbuddy checkin -f yaml',
  domain: 'copilot.tencent.com',
  strategy: Strategy.LOCAL,
  browser: false,
  args: [],
  columns: ['status', 'credit', 'streak_days', 'message'],
  func: async () => {
    process.stderr.write('[安全提示] 仅读取本机 WorkBuddy 登录态并请求官方签到接口，token 不输出、不落盘。\n');

    const cred = readToken();
    if (!cred) {
      return [{
        status: 'error',
        credit: 0,
        streak_days: '',
        message: '未找到本机 WorkBuddy 登录态，请确认已安装并登录 WorkBuddy 桌面端 v5.3.8+',
      }];
    }

    let r;
    try {
      r = await postJSON(`${API_BASE}/billing/meter/daily-checkin`, cred);
    } catch (e) {
      return [{
        status: 'error',
        credit: 0,
        streak_days: '',
        message: `签到请求失败（网络异常）：${e?.message || e}`,
      }];
    }

    if (r.status === 401 || r.status === 403) {
      return [{
        status: 'token_expired',
        credit: 0,
        streak_days: '',
        message: `令牌已过期或无权限（HTTP ${r.status}），请打开 WorkBuddy 刷新登录态后重试`,
      }];
    }

    // 该接口对「已签到」返回 HTTP 400 + code=10001，成功则返回 code=0；
    // 因此以响应体 code 为准，不依赖 HTTP 状态码。
    const code = r.json?.code;
    if (code === 0) {
      const data = r.json?.data || {};
      const credit = data.credit ?? 0;
      const streak = data.streak_days ?? '';
      return [{
        status: 'success',
        credit,
        streak_days: streak,
        message: `签到成功，领取 ${credit} 通用积分${streak !== '' ? `，连续签到 ${streak} 天` : ''}`,
      }];
    }
    if (code === 10001) {
      return [{
        status: 'already_checked_in',
        credit: 0,
        streak_days: '',
        message: '今日已签到，无需重复领取',
      }];
    }
    if (code != null) {
      return [{
        status: 'error',
        credit: 0,
        streak_days: '',
        message: `签到未成功（code=${code} msg=${r.json?.msg || ''}）`,
      }];
    }
    const hint = (r.text && r.text.length < 200) ? ` | ${r.text}` : '';
    return [{
      status: 'error',
      credit: 0,
      streak_days: '',
      message: `签到请求失败（HTTP ${r.status}）${hint}`,
    }];
  },
});
