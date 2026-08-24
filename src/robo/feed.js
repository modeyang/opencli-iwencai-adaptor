import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';

const DOMAIN = 'robo.datayes.com';
const GW_BASE = 'https://gw.datayes.com';

let _navPage = null;
let _navDone = false;
async function ensureNav(page) {
  if (_navPage === page && _navDone) return;
  await page.goto(`https://${DOMAIN}/robots.txt`);
  _navPage = page;
  _navDone = true;
}

function toQueryString(params) {
  if (!params) return '';
  return '?' + Object.entries(params)
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
}

async function roboFetch(page, path, opts = {}) {
  await ensureNav(page);
  const url = `${GW_BASE}${path}${toQueryString(opts.params)}`;
  let data;
  try {
    data = await page.evaluate(`(async () => {
      const res = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      if (!res.ok) return { __httpError: res.status, message: json?.message || text.slice(0, 200) };
      return json || { __malformed: true, message: 'invalid JSON' };
    })()`);
  } catch (err) {
    throw new CommandExecutionError(`萝卜投研请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (data?.__httpError) {
    const status = data.__httpError;
    if (status === 401 || status === 403) throw new AuthRequiredError(DOMAIN, '需要登录');
    throw new CommandExecutionError(`API (HTTP ${status}): ${data.message || ''}`);
  }
  if (data?.__malformed) throw new CommandExecutionError('无效 JSON');
  if (data?.code === -1) return data;
  if (data?.code !== 1) throw new CommandExecutionError(`API: ${data?.message || data?.code}`);
  return data;
}

// ─── feed list ───────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'list',
  access: 'read',
  description: '首页信息流 — 热门帖子和最新资讯',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'page', type: 'int', default: 1, help: '页码' },
    { name: 'size', type: 'int', default: 10, help: '每页数量' },
  ],
  columns: ['id', 'title', 'author', 'column_name', 'preview', 'tag', 'hot', 'related_stocks', 'time'],
  func: async (page, kwargs) => {
    const pageNum = Math.max(1, Number(kwargs.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(kwargs.size) || 10));

    const data = await roboFetch(page, '/rrp_mammon/web/feed/list', { params: { page: pageNum, size: pageSize } });
    const list = data.data?.list || [];
    if (!list.length) throw new CliError('EMPTY_RESULT', '信息流暂无内容');

    return list.map((item) => {
      const related = (item.related || []).map((r) => `${r.targetName}(${r.targetId})`).join(', ');
      return {
        id: item.id || '',
        title: item.title || '',
        author: item.realName || item.author || '',
        column_name: item.roboColumn?.name || '',
        preview: (item.contentPreview || '').slice(0, 120),
        tag: item.tag || '',
        hot: item.hot ? '🔥' : '',
        related_stocks: related,
        time: item.publishTime ? new Date(item.publishTime).toISOString().slice(0, 10) : '',
      };
    });
  },
});

// ─── feed detail ─────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'item',
  access: 'read',
  description: '查看帖子详情（含长文内容）',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'id', type: 'int', required: true, help: '帖子 ID' },
  ],
  columns: ['id', 'title', 'author', 'column_name', 'content', 'long_content_preview', 'related_stocks', 'tags', 'time'],
  func: async (page, kwargs) => {
    const feedId = Number(kwargs.id);
    if (!feedId) throw new CliError('INVALID_ARGUMENT', '请提供 --id（帖子 ID）', 'opencli robo item --id 620122');

    const data = await roboFetch(page, '/rrp_mammon/web/feed', { params: { id: feedId } });
    const item = data.data;
    if (!item) throw new CliError('EMPTY_RESULT', '帖子不存在或无法访问');

    const tags = (item.tagList || []).map((t) => t.targetName || t.name || '').filter(Boolean).join(', ');
    const related = (item.related || []).map((r) => `${r.targetName}(${r.targetId})`).join(', ');

    return [{
      id: item.id || feedId,
      title: item.title || '',
      author: item.authorNameList?.join(', ') || item.realName || '',
      column_name: item.roboColumn?.name || '',
      content: (item.contentText || item.content || '').slice(0, 500),
      long_content_preview: (item.longDocContent || '').slice(0, 300),
      related_stocks: related,
      tags,
      time: item.publishTime ? new Date(item.publishTime).toISOString().slice(0, 10) : '',
    }];
  },
});

// ─── feed search ─────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'find',
  access: 'read',
  description: '搜索信息流和全站内容',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'query', type: 'str', required: true, help: '搜索关键词' },
  ],
  columns: ['type', 'title', 'block_name', 'sugg_text', 'result_size'],
  func: async (page, kwargs) => {
    const query = String(kwargs.query || '').trim();
    if (!query) throw new CliError('INVALID_ARGUMENT', '请提供搜索关键词', 'opencli robo find "人工智能"');
    const data = await roboFetch(page, '/rrp_adventure/search', {
      params: { query, userType: '1', needSpellCheck: 'true', expandBlock: '1' },
    });
    const blocks = data.data?.blockList || [];
    if (!blocks.length) throw new CliError('EMPTY_RESULT', `未找到与「${query}」相关的内容`);
    return blocks.map((b) => ({
      type: b.type || '',
      title: b.title || '',
      block_name: b.properties?.themeName || '',
      sugg_text: b.suggText || '',
      result_size: b.vrResultSize || 0,
    }));
  },
});

// ─── feed columns ────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'columns',
  access: 'read',
  description: '信息流专栏列表',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [],
  columns: ['column_id', 'column_name', 'summary', 'free', 'logo'],
  func: async (page, kwargs) => {
    const data = await roboFetch(page, '/rrp_mammon/web/feed/list', { params: { page: 1, size: 50 } });
    const list = data.data?.list || [];
    if (!list.length) throw new CliError('EMPTY_RESULT', '暂无专栏数据');
    const seen = new Set();
    const columns = [];
    for (const item of list) {
      const col = item.roboColumn;
      if (!col || seen.has(col.id)) continue;
      seen.add(col.id);
      columns.push({
        column_id: col.id,
        column_name: col.name || '',
        summary: (col.summary || '').slice(0, 100),
        free: col.free ? '免费' : '付费',
        logo: col.logo || '',
      });
    }
    return columns;
  },
});

// ─── feed watch ──────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'watch',
  access: 'read',
  description: '大盘预测（沪深 300 看多概率）',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [],
  columns: ['target', 'probability', 'prediction', 'period', 'up_limit_ratio', 'down_limit_ratio'],
  func: async (page, kwargs) => {
    const data = await roboFetch(page, '/rrp_adventure/web/market/watch');
    const d = data.data || {};
    return [{
      target: d.target || '沪深300',
      probability: d.probability != null ? `${(d.probability * 100).toFixed(0)}%` : '',
      prediction: d.predictionResult != null ? (d.predictionResult > 0 ? '看多' : '看空') : '',
      period: d.predictionPeriod || '',
      up_limit_ratio: d.ending?.upLimitRatio != null ? d.ending.upLimitRatio : '',
      down_limit_ratio: d.ending?.downLimitRatio != null ? d.ending.downLimitRatio : '',
    }];
  },
});
