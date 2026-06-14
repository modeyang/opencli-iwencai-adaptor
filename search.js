import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, CommandExecutionError } from '@jackwener/opencli/errors';

cli({
  site: 'iwencai',
  name: 'search',
  access: 'read',
  description: '使用问财AI搜索，检索新闻、公告、研报、董秘问答等',
  domain: 'www.iwencai.com',
  strategy: Strategy.UI,
  browser: true,
  args: [
    { name: 'q', type: 'string', required: true, positional: true, help: '搜索关键词或问题' },
    { name: 'scope', default: '全部', help: '搜索范围：全部、新闻、公告、研报、董秘问答、专家点评、百科、图表' },
    { name: 'timeout', type: 'int', default: 60, help: '等待结果超时秒数' },
  ],
  columns: ['query', 'scope', 'results'],
  func: async (page, kwargs) => {
    const query = String(kwargs.q || '').trim();
    if (!query) throw new CliError('INVALID_ARGUMENT', '请提供搜索关键词', 'opencli iwencai search "新能源政策"');

    const scope = String(kwargs.scope || '全部');
    const timeoutSec = Math.max(20, Number(kwargs.timeout) || 60);

    await page.goto('https://www.iwencai.com/search', { settleMs: 2000 });

    try {
      await page.wait({ selector: '#app', timeout: 10 });
    } catch {
      throw new CommandExecutionError('问财搜索页面加载超时，请确认已登录');
    }

    // 选择搜索范围
    if (scope !== '全部') {
      try {
        await page.click({ text: scope, timeout: 3 });
        await page.wait(1);
      } catch { /* ignore */ }
    }

    // evaluate 输入 + 触发发送
    await page.evaluate(`(async () => {
      const text = ${JSON.stringify(query)};
      const selectors = ['textarea', 'input[type="text"]', '[contenteditable="true"]', 'input'];
      let input = null;
      for (const sel of selectors) {
        input = document.querySelector(sel);
        if (input) break;
      }
      if (!input) throw new Error('找不到搜索输入框');
      input.focus();

      if (input.getAttribute('contenteditable') === 'true') {
        input.innerHTML = '';
        const p = document.createElement('p');
        p.textContent = text;
        input.appendChild(p);
      } else {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
          || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) { setter.call(input, text); }
        else { input.value = text; }
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));

      await new Promise(r => setTimeout(r, 500));

      // 尝试点击发送按钮
      const sendBtn = document.querySelector('[class*="send"]');
      if (sendBtn) {
        sendBtn.click();
      } else {
        input.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
        }));
      }
    })()`);

    // 等待结果
    const timeoutMs = timeoutSec * 1000;
    const startTime = Date.now();
    let results = '';
    let prevLen = 0;
    let stableCount = 0;

    while (Date.now() - startTime < timeoutMs) {
      const result = await page.evaluate(`(() => {
        const titles = document.querySelectorAll('h1, h2, h3, h4, [class*="title"]');
        const seen = new Set();
        const texts = [];
        for (const el of Array.from(titles)) {
          const t = (el.textContent || '').trim();
          if (t && t.length > 5 && !seen.has(t) &&
              !t.includes('问财AI') && !t.includes('搜索范围') &&
              !t.includes('问题推荐') && !t.includes('聊天')) {
            texts.push(t);
            seen.add(t);
          }
        }
        if (texts.length > 2) return { content: texts.join('\\n') };

        const descs = document.querySelectorAll('p, [class*="desc"], [class*="summary"]');
        for (const el of Array.from(descs).slice(0, 10)) {
          const t = (el.textContent || '').trim();
          if (t && t.length > 20 && !seen.has(t) && !t.includes('浙江同花顺')) {
            texts.push(t);
            seen.add(t);
          }
        }
        if (texts.length > 1) return { content: texts.join('\\n\\n') };

        return { content: '' };
      })()`);

      results = result.content;
      if (results.length > 20) {
        if (results.length === prevLen) {
          stableCount++;
          if (stableCount >= 3) break;
        } else {
          stableCount = 0;
          prevLen = results.length;
        }
      }
      await page.wait(2);
    }

    if (!results) {
      throw new CliError('EMPTY_RESULT', '未获取到搜索结果', '可尝试调整搜索范围或关键词');
    }

    return [{
      query,
      scope,
      results: results.length > 8000 ? results.substring(0, 8000) + '...[内容过长已截断]' : results,
    }];
  },
});
