import { cli, Strategy } from '@jackwener/opencli/registry';
import {
  ArgumentError,
  AuthRequiredError,
  CommandExecutionError,
  EmptyResultError,
  TimeoutError,
} from '@jackwener/opencli/errors';

const URL = 'https://mastersgo.cc/';
const DOMAIN = 'mastersgo.cc';

function positiveInt(value, defaultValue, label, { min = 1, max = null } = {}) {
  const raw = value ?? defaultValue;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new ArgumentError(`${label} must be a positive integer`);
  if (n < min) throw new ArgumentError(`${label} must be >= ${min}`);
  if (max !== null && n > max) throw new ArgumentError(`${label} must be <= ${max}`);
  return n;
}

function compact(value, max) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function extractSection(rawText, startLabels, endLabels) {
  const raw = String(rawText ?? '').trim();
  if (!raw) return null;
  const starts = startLabels.map((label) => raw.indexOf(label)).filter((index) => index >= 0);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const lineEnd = raw.indexOf('\n', start);
  const bodyStart = lineEnd >= 0 ? lineEnd + 1 : start + startLabels[0].length;
  const ends = endLabels.map((label) => raw.indexOf(label, bodyStart)).filter((index) => index > bodyStart);
  const end = ends.length ? Math.min(...ends) : raw.length;
  const section = raw.slice(bodyStart, end).trim();
  return section || null;
}

function extractScore(rawText, fallback) {
  const raw = String(rawText ?? '');
  const direct = raw.match(/(?:投资吸引力评分|Investment Attractiveness Score)\s*\n+\s*(\d{1,3}\s*\/\s*100)/i);
  if (direct) return direct[1].replace(/\s+/g, '');
  const any = raw.match(/(?:^|\D)(100|[1-9]\d?)\s*\/\s*100(?:\D|$)/);
  if (any) return `${any[1]}/100`;
  return fallback ? compact(fallback, 80) : null;
}

async function waitForReady(page) {
  try {
    await page.wait({ selector: '#news-input', timeout: 15 });
  } catch {
    throw new CommandExecutionError('mastersgo page did not expose #news-input');
  }
}

async function submitAnalysis(page, content) {
  const result = await page.evaluate(`(async () => {
    const content = ${JSON.stringify(content)};
    const input = document.querySelector('#news-input');
    if (!input) return { ok: false, code: 'NO_INPUT' };

    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    input.focus();
    if (setter) setter.call(input, content);
    else input.value = content;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));

    await new Promise((resolve) => setTimeout(resolve, 300));

    const buttons = Array.from(document.querySelectorAll('button'));
    const start = buttons.find((btn) => /开始分析|Start Analysis|Analyze/i.test((btn.textContent || '').trim()));
    if (!start) return { ok: false, code: 'NO_START_BUTTON' };
    if (start.disabled) return { ok: false, code: 'START_DISABLED', text: start.textContent || '' };
    start.click();
    return { ok: true };
  })()`);

  if (result?.ok) return;
  if (result?.code === 'NO_INPUT') throw new CommandExecutionError('mastersgo input textarea not found');
  if (result?.code === 'NO_START_BUTTON') throw new CommandExecutionError('mastersgo start-analysis button not found');
  if (result?.code === 'START_DISABLED') {
    throw new CommandExecutionError(`mastersgo start-analysis button is disabled: ${result.text || ''}`);
  }
  throw new CommandExecutionError('mastersgo analysis submission failed');
}

async function extractReport(page) {
  return page.evaluate(`(() => {
    const alertText = Array.from(document.querySelectorAll('[role="alert"], .bg-red-50, .text-red-800'))
      .map((el) => (el.textContent || '').trim())
      .filter(Boolean)
      .join('\\n');

    const report = document.querySelector('.printable-area');
    if (!report) {
      const body = (document.body?.innerText || '').trim();
      return {
        hasReport: false,
        generating: /分析中|生成|Researching|Analyzing|Evaluating|Finalizing|完成报告/.test(body),
        alertText,
        bodyText: body.slice(0, 3000),
      };
    }

    const text = (report.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim();
    const readAfter = (headingPattern) => {
      const headings = Array.from(report.querySelectorAll('h2,h3,h4'));
      const heading = headings.find((el) => headingPattern.test((el.textContent || '').trim()));
      if (!heading) return '';
      const parts = [];
      let node = heading.nextElementSibling;
      while (node && !/^H[234]$/.test(node.tagName)) {
        const t = (node.innerText || node.textContent || '').trim();
        if (t) parts.push(t);
        node = node.nextElementSibling;
      }
      return parts.join('\\n').trim();
    };
    const scoreText = Array.from(report.querySelectorAll('p,span,div'))
      .map((el) => (el.textContent || '').trim())
      .filter((t) => t.length <= 120)
      .find((t) => /(?:^|\\D)(?:[1-9]\\d?|100)(?:\\D|$)/.test(t) && /分|score|Score/i.test(t)) || '';

    return {
      hasReport: true,
      generating: false,
      alertText,
      title: (report.querySelector('h2')?.textContent || '').trim(),
      source: (Array.from(report.querySelectorAll('p,span'))
        .map((el) => (el.textContent || '').trim())
        .find((t) => /分析来源|Analysis Source/.test(t)) || '').replace(/^(分析来源|Analysis Source)[:：]?\\s*/, ''),
      summary: readAfter(/总体概述|Overall Summary/i),
      strategy: readAfter(/投资策略|Investment Strategy/i),
      risks: readAfter(/潜在风险|Potential Risks/i),
      sentiment: readAfter(/市场情绪|Market Sentiment/i),
      scoreText,
      rawText: text,
    };
  })()`);
}

cli({
  site: 'mastersgo',
  name: 'analyze',
  access: 'read',
  description: '将投资材料粘贴到超级挖掘机并返回分析结果',
  example: 'opencli mastersgo analyze "AI服务器MLCC..." --timeout 180 -f yaml',
  domain: DOMAIN,
  strategy: Strategy.UI,
  browser: true,
  siteSession: 'persistent',
  args: [
    { name: 'content', type: 'string', required: true, positional: true, help: '要分析的文章正文、URL 内容或主题' },
    { name: 'timeout', type: 'int', default: 180, help: '等待分析完成的秒数 (30-600)' },
    { name: 'raw-limit', type: 'int', default: 12000, help: 'rawText 最大字符数 (1000-50000)' },
  ],
  columns: ['query', 'title', 'score', 'summary', 'strategy', 'risks', 'sentiment', 'source', 'rawText'],
  func: async (page, args) => {
    const content = String(args.content ?? '').trim();
    if (!content) throw new ArgumentError('content is required');

    const timeoutSec = positiveInt(args.timeout, 180, 'timeout', { min: 30, max: 600 });
    const rawLimit = positiveInt(args['raw-limit'], 12000, 'raw-limit', { min: 1000, max: 50000 });

    await page.goto(URL, { settleMs: 2000 });
    await waitForReady(page);
    await submitAnalysis(page, content);

    const startedAt = Date.now();
    let last = null;
    while (Date.now() - startedAt < timeoutSec * 1000) {
      last = await extractReport(page);

      if (last.alertText) {
        if (/请先配置模型|configure your model|API|密钥|key/i.test(last.alertText)) {
          throw new AuthRequiredError(DOMAIN, last.alertText);
        }
        if (/分析失败|analysis failed|rate limit|次数已达上限/i.test(last.alertText)) {
          throw new CommandExecutionError(last.alertText);
        }
      }

      if (last.hasReport && (last.summary || last.rawText.length > 500)) break;
      await page.wait(2);
    }

    if (!last?.hasReport) throw new TimeoutError('mastersgo analyze', timeoutSec);
    if (!last.rawText || last.rawText.length < 100) {
      throw new EmptyResultError('mastersgo analyze', 'report was rendered but did not contain enough text');
    }

    const rawText = last.rawText.slice(0, rawLimit);
    const strategy = last.strategy
      || extractSection(rawText, ['投资策略', 'Investment Strategy'], ['投资时间维度策略', '🎯', '本报告由', 'Allocation Cadence']);
    const sentiment = last.sentiment
      || extractSection(rawText, ['市场情绪与催化剂', 'Market Sentiment'], ['行业与产业链', 'Industry & Supply Chain']);

    return [{
      query: compact(content, 120),
      title: last.title || null,
      score: extractScore(last.rawText, last.scoreText),
      summary: last.summary || null,
      strategy,
      risks: last.risks || null,
      sentiment,
      source: last.source || null,
      rawText,
    }];
  },
});
