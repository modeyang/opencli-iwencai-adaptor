/**
 * 问财 AI 对话 — 发送问题、查看历史、恢复会话
 *
 * API: https://www.iwencai.com/gateway/aime/robotdata/
 */
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';

const DOMAIN = 'www.iwencai.com';
const BASE = 'https://www.iwencai.com/gateway/aime/robotdata';

// ─── 工具 ────────────────────────────────────────────────────────────────────

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function aimeFetch(page, path, opts = {}) {
  const url = `${BASE}${path}`;
  const qs = opts.params
    ? '?' + Object.entries(opts.params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
    : '';
  const fullUrl = url + qs;

  // 使用 robots.txt 轻量导航注入 Cookie
  let data;
  try {
    data = await page.evaluate(`(async () => {
      const res = await fetch(${JSON.stringify(fullUrl)}, {
        method: ${JSON.stringify(opts.method || 'GET')},
        credentials: 'include',
        headers: ${JSON.stringify(opts.headers || {})},
        body: ${opts.body ? JSON.stringify(JSON.stringify(opts.body)) : 'undefined'}
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      if (!res.ok) return { __httpError: res.status, message: json?.status_msg || text.slice(0, 200) };
      return json || { __malformed: true, message: text.slice(0, 100) };
    })()`);
  } catch (err) {
    throw new CommandExecutionError(`问财请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (data?.__httpError) {
    const status = data.__httpError;
    if (status === 401 || status === 403) throw new AuthRequiredError(DOMAIN, '需要登录');
    throw new CommandExecutionError(`问财 API 错误 (HTTP ${status}): ${data.message || ''}`);
  }
  if (data?.__malformed) throw new CommandExecutionError('问财返回了无效的 JSON');
  if (data?.status_code && data.status_code !== 0) {
    throw new CommandExecutionError(`问财 API 错误: ${data.status_msg || data.status_code}`);
  }
  return data;
}

// ─── history: 历史会话管理（跨 chat/screener/search 共享） ──────────────────

cli({
  site: 'iwencai',
  name: 'history',
  access: 'read',
  description: '管理问财历史会话 — 列出、搜索、删除',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'search', type: 'str', help: '按关键词搜索历史会话标题' },
    { name: 'size', type: 'int', default: 30, help: '返回数量' },
    { name: 'delete', type: 'str', help: '删除指定 session_id 的会话' },
    { name: 'group', type: 'str', default: 'all', help: '时间分组: all, 7days, 30days, earlier', choices: ['all', '7days', '30days', 'earlier'] },
  ],
  columns: ['rank', 'session_id', 'title', 'time', 'group'],
  func: async (page, kwargs) => {
    // 轻量导航
    await page.goto(`https://${DOMAIN}/robots.txt`);

    const deleteId = String(kwargs.delete || '').trim();
    if (deleteId) {
      await aimeFetch(page, '/user_session/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { session_id: deleteId },
      });
      return [{ rank: 1, session_id: deleteId, title: '已删除', time: '', group: '' }];
    }

    const size = Math.min(100, Math.max(5, Number(kwargs.size) || 30));
    const data = await aimeFetch(page, '/user_session/scroll', { params: { page_size: size } });
    const sessions = data.data?.sessions || [];

    if (!sessions.length) throw new CliError('EMPTY_RESULT', '没有历史会话');

    const searchTerm = String(kwargs.search || '').trim().toLowerCase();
    const groupFilter = String(kwargs.group || 'all');

    let filtered = sessions;
    if (searchTerm) {
      filtered = sessions.filter((s) => (s.title || '').toLowerCase().includes(searchTerm));
    }
    if (groupFilter !== 'all') {
      const map = { '7days': '7days', '30days': '30days', 'earlier': 'earlier' };
      filtered = filtered.filter((s) => s.group_desc === map[groupFilter]);
    }

    if (!filtered.length) {
      const hint = searchTerm ? `含「${searchTerm}」的` : (groupFilter !== 'all' ? `分组「${groupFilter}」的` : '');
      throw new CliError('EMPTY_RESULT', `没有${hint}历史会话`);
    }

    return filtered.map((s, i) => ({
      rank: i + 1,
      session_id: s.session_id || '',
      title: (s.title || '').slice(0, 120),
      time: formatTime(s.last_update_time),
      group: s.group_desc || '',
    }));
  },
});

// ─── chat: AI 对话 ───────────────────────────────────────────────────────────

cli({
  site: 'iwencai',
  name: 'chat',
  access: 'read',
  description: '向问财AI对话发送问题，获取AI回复。支持恢复历史会话',
  domain: DOMAIN,
  strategy: Strategy.UI,
  browser: true,
  args: [
    { name: 'q', type: 'string', positional: true, help: '提问内容' },
    { name: 'timeout', type: 'int', default: 90, help: '等待回复超时秒数' },
    { name: 'new', type: 'boolean', default: false, help: '开启新对话（忽略当前会话）' },
    { name: 'resume', type: 'string', help: '恢复到指定 session_id 的历史会话，不加 q 则仅查看内容' },
    { name: 'list', type: 'boolean', default: false, help: '仅列出当前页面的历史会话信息，不提问' },
  ],
  columns: ['query', 'answer'],
  func: async (page, kwargs) => {
    const query = String(kwargs.q || '').trim();
    const resumeId = String(kwargs.resume || '').trim();

    if (!query && !kwargs.list && !resumeId) {
      throw new CliError('INVALID_ARGUMENT', '请提供提问内容', 'opencli iwencai chat "今日大盘走势如何"');
    }

    const timeoutSec = Math.max(20, Number(kwargs.timeout) || 90);

    // 导航：如果指定了 resume 会话，直接加载该会话页面
    const chatUrl = resumeId
      ? `https://www.iwencai.com/chat/${resumeId}`
      : 'https://www.iwencai.com/chat';
    await page.goto(chatUrl, { settleMs: 2000 });

    // 等待聊天区域就绪
    await page.wait({ selector: '#aime-chat', timeout: 15 });

    // 仅列表模式：提取当前会话信息
    if (kwargs.list) {
      const info = await page.evaluate(`(() => {
        const chat = document.querySelector('#aime-chat');
        const msgs = chat ? (chat.textContent || '').trim() : '';
        const items = document.querySelectorAll('.history-query-item .history-query');
        const history = Array.from(items).slice(0, 10).map(el => (el.textContent || '').trim());
        return { msgsLen: msgs.length, msgsPreview: msgs.slice(0, 300), recentHistory: history };
      })()`);
      return [{
        query: '(列表)',
        answer: `当前会话长度: ${info.msgsLen} 字符\n最近历史:\n${info.recentHistory.map((h, i) => `  ${i + 1}. ${h}`).join('\n')}\n\n提示: 使用 --resume SESSION_ID 恢复会话`,
      }];
    }

    // 仅查看模式：resume 但没有提问 → 只提取已有消息
    if (resumeId && !query) {
      await page.wait(3); // 等待 SPA 水合渲染消息

      const content = await page.evaluate(`(() => {
        const chat = document.querySelector('#aime-chat');
        if (!chat) return '(无内容)';

        // 方法1: 提取 p 段落
        const paragraphs = Array.from(chat.querySelectorAll('p'));
        const lines = [];
        for (const p of paragraphs) {
          const t = (p.textContent || '').trim();
          if (!t || t.length < 3) continue;
          if (t.includes('Hi，我是问财') || t.includes('智能投顾助理')) continue;
          if (t.includes('问财免费版说明') || t.includes('从问句开始')) continue;
          if (t.includes('热门讨论') && t.length > 50) continue;
          if (t.includes('下载手机版') || t.includes('返回旧版')) continue;
          lines.push(t);
        }

        // 方法2: 如果 p 标签不够，从 message 容器中提取
        if (lines.length < 3) {
          const msgContainers = chat.querySelectorAll('[class*=\"message\"]');
          for (const mc of msgContainers) {
            const ps = mc.querySelectorAll('p');
            if (ps.length) continue; // 已有 p 的跳过
            const t = (mc.textContent || '').trim();
            if (t && t.length > 5 && !t.includes('热门讨论') && !t.includes('下载手机版')) {
              // 去重
              if (!lines.some(l => l.includes(t.slice(0, 20)))) {
                lines.push(t);
              }
            }
          }
        }

        return lines.join('\\n\\n');
      })()`);

      if (!content || content.length < 10) {
        throw new CliError('EMPTY_RESULT', '该会话无内容或内容为空');
      }

      return [{
        query: `[查看历史] session: ${resumeId}`,
        answer: content.length > 8000 ? content.substring(0, 8000) + '...[内容过长已截断]' : content,
      }];
    }

    // 如果需要新对话，点击"新对话"按钮
    if (kwargs.new && !resumeId) {
      try {
        await page.click({ text: '新对话', timeout: 3 });
        await page.wait(1);
      } catch { /* ignore */ }
    }

    // 输入文本并发送
    await page.evaluate(`(async () => {
      const text = ${JSON.stringify(query)};
      const input = document.querySelector('#footInput [contenteditable="true"]');
      if (!input) throw new Error('找不到输入框');
      input.focus();
      input.innerHTML = '';
      const p = document.createElement('p');
      p.textContent = text;
      input.appendChild(p);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const sel = window.getSelection();
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      sel.addRange(range);
      await new Promise(r => setTimeout(r, 500));
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
      }));
    })()`);

    // 轮询等待 AI 回复
    const timeoutMs = timeoutSec * 1000;
    const startTime = Date.now();

    // 记录发送前段落数，用于判定新内容是否出现
    const preParaCount = await page.evaluate(`(() => {
      const chat = document.querySelector('#aime-chat');
      return chat ? chat.querySelectorAll('p').length : 0;
    })()`);

    let answer = '';
    let prevLen = 0;
    let stableCount = 0;
    let pollInterval = 1;

    while (Date.now() - startTime < timeoutMs) {
      const result = await page.evaluate(`(() => {
        const chat = document.querySelector('#aime-chat');
        if (!chat) return { answer: '', generating: false, total: 0 };

        const allPs = chat.querySelectorAll('p');
        const total = allPs.length;
        // 只取后 30 段，避免旧历史污染（恢复会话场景）
        const recentTexts = Array.from(allPs).slice(Math.max(0, total - 30))
          .map(p => (p.textContent || '').trim());
        const texts = recentTexts.filter(t => {
          if (!t || t.length < 4) return false;
          if (t.includes('Hi，我是问财')) return false;
          if (t.includes('智能投顾助理')) return false;
          return true;
        });
        const answer = texts.join('\\n\\n');
        const stopBtn = Array.from(chat.querySelectorAll('button, span, div'))
          .find(el => /停止|stop/i.test((el.textContent || '').trim()));
        return { answer, generating: !!stopBtn, total };
      })()`);

      answer = result.answer;
      const hasNewContent = result.total > preParaCount + 2; // 至少新增了几个段落

      if (answer.length > 30 && hasNewContent && answer.length === prevLen) {
        stableCount++;
        if (stableCount >= 3 && !result.generating) break;
        if (stableCount >= 5) break;
        pollInterval = 2;
      } else if (answer.length > prevLen && (result.generating || hasNewContent)) {
        stableCount = 0;
        prevLen = answer.length;
        pollInterval = 1;
      } else {
        stableCount = 0;
        pollInterval = 1;
      }

      await page.wait(pollInterval);
    }

    if (!answer || answer.length < 10) {
      throw new CliError('EMPTY_RESULT', `未获取到AI回复内容 (等待了${timeoutSec}秒)`);
    }

    return [{
      query: `${resumeId ? '[恢复会话] ' : ''}${query}`,
      answer: answer.length > 8000 ? answer.substring(0, 8000) + '...[内容过长已截断]' : answer,
    }];
  },
});
