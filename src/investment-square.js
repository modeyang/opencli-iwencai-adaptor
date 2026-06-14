/**
 * 问财投研库 (Investment Square) — 主题板块、文章浏览、关注管理
 *
 * API base: https://www.iwencai.com/gateway/iwc-web-business-center/news/themes/
 *
 * 内置板块名→subId 缓存（24h TTL）。同一命令调用内只导航一次，减少浏览器往返开销。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';

// ─── 常量 ────────────────────────────────────────────────────────────────────

const DOMAIN = 'www.iwencai.com';
const BASE = 'https://www.iwencai.com/gateway/iwc-web-business-center/news/themes';
const CACHE_FILE = join(homedir(), '.opencli', 'cache', 'iwencai-topics.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// ─── 导航复用：同一调用内只 goto 一次 ────────────────────────────────────────

let _navPage = null;   // 上次导航的 page 对象引用
let _navDone = false;

async function ensureNav(page) {
  if (_navPage === page && _navDone) return;   // 同一 page 已导航
  // 导航到轻量静态文件而非完整 SPA，大幅减少页面加载耗时
  await page.goto(`https://${DOMAIN}/robots.txt`);
  _navPage = page;
  _navDone = true;
}

/** 将参数对象序列化为 query string */
function toQueryString(params) {
  if (!params) return '';
  return '?' + Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
}

/**
 * 单次 API 请求（自动复用导航）。
 */
async function iwencaiFetch(page, path, opts = {}) {
  await ensureNav(page);
  const url = `${BASE}${path}${toQueryString(opts.params)}`;
  return rawFetch(page, url);
}

/**
 * 在已导航的 page 上执行单次 fetch。
 */
async function rawFetch(page, url) {
  let data;
  try {
    data = await page.evaluate(`(async () => {
      const res = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      if (!res.ok) {
        return { __httpError: res.status, message: json?.status_msg || text.slice(0, 200) };
      }
      return json || { __malformed: true, message: 'invalid JSON' };
    })()`);
  } catch (err) {
    throw new CommandExecutionError(`问财请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (data?.__httpError) {
    const status = data.__httpError;
    if (status === 401 || status === 403) {
      throw new AuthRequiredError(DOMAIN, '需要登录 — 请在 Chrome 中登录问财');
    }
    throw new CommandExecutionError(`问财 API 错误 (HTTP ${status}): ${data.message || ''}`);
  }

  if (data?.__malformed) throw new CommandExecutionError('问财返回了无效的 JSON');

  const code = data?.status_code;
  if (code !== 0) {
    throw new CommandExecutionError(`问财 API 错误: ${data?.status_msg || code}`);
  }

  return data;
}

/**
 * 批量并行请求：在浏览器中一次 evaluate 发出所有请求。
 * 大幅减少 --days 翻页 / 缓存建立时的往返开销。
 *
 * @param {object} page
 * @param {{ path: string, params?: object }[]} requests
 * @returns {Promise<object[]>}  按请求顺序返回的 API 响应体
 */
async function iwencaiFetchBatch(page, requests) {
  await ensureNav(page);

  const urls = requests.map((r) => `${BASE}${r.path}${toQueryString(r.params)}`);

  let results;
  try {
    results = await page.evaluate(`(async () => {
      const urls = ${JSON.stringify(urls)};
      const results = await Promise.all(urls.map(async (u) => {
        try {
          const res = await fetch(u, { credentials: 'include' });
          const text = await res.text();
          let json = null;
          try { json = JSON.parse(text); } catch (_) {}
          if (!res.ok) {
            return { __httpError: res.status, message: json?.status_msg || text.slice(0, 200) };
          }
          return json || { __malformed: true, message: 'invalid JSON' };
        } catch (e) {
          return { __fetchError: e.message };
        }
      }));
      return results;
    })()`);
  } catch (err) {
    throw new CommandExecutionError(`问财批量请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 检查每个响应
  const parsed = [];
  for (const data of results) {
    if (data?.__fetchError) {
      throw new CommandExecutionError(`问财请求失败: ${data.__fetchError}`);
    }
    if (data?.__httpError) {
      const status = data.__httpError;
      if (status === 401 || status === 403) {
        throw new AuthRequiredError(DOMAIN, '需要登录 — 请在 Chrome 中登录问财');
      }
      throw new CommandExecutionError(`问财 API 错误 (HTTP ${status}): ${data.message || ''}`);
    }
    if (data?.__malformed) throw new CommandExecutionError('问财返回了无效的 JSON');
    if (data?.status_code !== 0) {
      throw new CommandExecutionError(`问财 API 错误: ${data?.status_msg || data?.status_code}`);
    }
    parsed.push(data);
  }
  return parsed;
}

// ─── 缓存模块 ────────────────────────────────────────────────────────────────

/**
 * @typedef {{ subId: string, themeId: string, streamId: string, tabs: {id:number, name:string}[] }} TopicEntry
 */

function loadCacheFromDisk() {
  try {
    if (!existsSync(CACHE_FILE)) return null;
    const raw = readFileSync(CACHE_FILE, 'utf-8');
    const data = JSON.parse(raw);
    if (!data?.updated_at || !data?.topics) return null;
    if (Date.now() - data.updated_at > CACHE_TTL_MS) return null;
    return data;
  } catch { return null; }
}

function saveCacheToDisk(featured, subscribed, other) {
  const map = {};
  const ingest = (items) => {
    for (const item of items) {
      const name = item.themeName;
      if (!name || map[name]) continue;
      map[name] = {
        subId: String(item.subId || ''),
        themeId: String(item.themeId || ''),
        streamId: String((item.tabs || [])[0]?.id || item.subId || ''),
        tabs: (item.tabs || []).map((t) => ({ id: t.id, name: t.name })),
        followers: item.subedNum || 0,
        description: (item.introduction || '').slice(0, 100),
      };
    }
  };
  ingest(featured || []);
  ingest(subscribed || []);
  ingest(other || []);
  try {
    mkdirSync(dirname(CACHE_FILE), { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify({ updated_at: Date.now(), topics: map }, null, 2));
  } catch { /* 磁盘写入失败降级 */ }
}

let _memCache = null;

/** 批量拉取三类板块数据，并行请求 */
async function fetchAllTopics(page) {
  const [fRes, sRes, oRes] = await iwencaiFetchBatch(page, [
    { path: '/v1/choice/get/' },
    { path: '/v2/subscribe/page/', params: { page: 0, size: 100 } },
    { path: '/v1/page/', params: { page: 1, size: 50, type: 'other' } },
  ]);
  const fItems = fRes.result || [];
  const sItems = sRes.result?.datas || [];
  const oItems = oRes.result?.datas || [];
  saveCacheToDisk(fItems, sItems, oItems);

  const map = {};
  const ingest = (items) => {
    for (const item of items) {
      const name = item.themeName;
      if (!name || map[name]) continue;
      map[name] = {
        subId: String(item.subId || ''),
        themeId: String(item.themeId || ''),
        streamId: String((item.tabs || [])[0]?.id || item.subId || ''),
        tabs: (item.tabs || []).map((t) => ({ id: t.id, name: t.name })),
        followers: item.subedNum || 0,
        description: (item.introduction || '').slice(0, 100),
      };
    }
  };
  ingest(fItems); ingest(sItems); ingest(oItems);
  return map;
}

async function getCache(page, forceRefresh) {
  if (!forceRefresh && _memCache?.topics && Object.keys(_memCache.topics).length > 0) {
    return _memCache.topics;
  }
  const disk = !forceRefresh ? loadCacheFromDisk() : null;
  if (disk) {
    _memCache = disk;
    return disk.topics;
  }
  const map = await fetchAllTopics(page);
  _memCache = { updated_at: Date.now(), topics: map };
  return map;
}

function lookupTopic(cache, name) {
  const n = String(name).trim();
  if (!n) return null;
  if (cache[n]) {
    const t = cache[n];
    return { subId: t.subId, streamId: t.streamId, name: n, themeId: t.themeId };
  }
  const keys = Object.keys(cache);
  const prefixMatch = keys.find((k) => k.startsWith(n));
  if (prefixMatch) {
    const t = cache[prefixMatch];
    return { subId: t.subId, streamId: t.streamId, name: prefixMatch, themeId: t.themeId };
  }
  const containsMatch = keys.find((k) => k.includes(n));
  if (containsMatch) {
    const t = cache[containsMatch];
    return { subId: t.subId, streamId: t.streamId, name: containsMatch, themeId: t.themeId };
  }
  return null;
}

async function resolveTopic(page, kwargs) {
  const topicName = String(kwargs.topic || '').trim();
  const subId = Number(kwargs['sub-id']) || 0;
  const forceRefresh = Boolean(kwargs.refresh);

  if (topicName) {
    const cache = await getCache(page, forceRefresh);
    const found = lookupTopic(cache, topicName);
    if (!found) {
      const available = Object.keys(cache).slice(0, 10).join(', ');
      throw new CliError('INVALID_ARGUMENT',
        `未找到板块「${topicName}」，可用板块: ${available}...`,
        `opencli iwencai topics --refresh`);
    }
    return found;
  }
  if (subId) {
    const cache = await getCache(page, false);
    let streamId = String(subId);
    for (const entry of Object.values(cache)) {
      if (entry.subId === String(subId)) { streamId = entry.streamId; break; }
    }
    return { subId: String(subId), streamId, name: null, themeId: null };
  }
  throw new CliError('INVALID_ARGUMENT',
    '请提供 --topic "板块名" 或 --sub-id <数字>',
    'opencli iwencai articles --topic "CPO概念"');
}

// ─── 工具函数 ────────────────────────────────────────────────────────────────

function buildNewsUrl(uniqueId, ts) {
  if (!uniqueId || !ts) return '';
  const d = new Date(ts * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `http://news.10jqka.com.cn/${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}/c${uniqueId}.shtml`;
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function mapArticleRow(item, rank) {
  return {
    rank,
    unique_id: item.uniqueId || '',
    title: item.title || '',
    abstract: (item.abstractInfo || '').replace(/\n/g, ' ').slice(0, 120),
    source: item.source || '',
    time: formatTime(item.rtime || item.ctime),
    url: item.url || '',
  };
}

/**
 * 按天过滤模式：预估所需页数，批量并行拉取，然后裁剪。
 *
 * 策略：
 *   1. 先拉 page=1 看最新/最旧文章时间差，估算总页数
 *   2. 一次批量拉取剩余页
 * 这样 --days 模式下 2-3 页只需 1 次浏览器往返（vs. 原来的 N 次）。
 */
const DAYS_MAX_PAGES = 20;
const DAYS_PER_PAGE = 50;

async function fetchArticlesByDays(page, streamId, days) {
  await ensureNav(page);
  const cutoff = Date.now() - days * 86400000;

  // 第一步：拉第一页，判断是否还需要更多
  const p1Url = `${BASE}/v1/content/page/?streamId=${streamId}&page=1&size=${DAYS_PER_PAGE}`;
  const p1 = await rawFetch(page, p1Url);
  let items = p1.result || [];
  if (!items.length) return [];

  // 检查最后一篇文章是否已在 cutoff 之前
  const lastTs = items[items.length - 1];
  const lastTime = (lastTs.rtime || lastTs.ctime) * 1000;
  if (lastTime < cutoff || items.length < DAYS_PER_PAGE) {
    // 一页就够，或数据不足一页（说明没有更多了）
    return items.filter((a) => (a.rtime || a.ctime) * 1000 >= cutoff);
  }

  // 第二步：批量拉取剩余页面（预估还需要 days*3 页，封顶 20）
  const estPages = Math.min(DAYS_MAX_PAGES - 1, Math.max(2, Math.ceil(days * 3)));
  const batchReqs = [];
  for (let p = 2; p <= 1 + estPages; p++) {
    batchReqs.push({ path: '/v1/content/page/', params: { streamId, page: p, size: DAYS_PER_PAGE } });
  }

  const batchResults = await iwencaiFetchBatch(page, batchReqs);
  for (const res of batchResults) {
    const pageItems = res.result || [];
    if (!pageItems.length) break;
    let stopEarly = false;
    for (const item of pageItems) {
      if ((item.rtime || item.ctime) * 1000 < cutoff) { stopEarly = true; break; }
      items.push(item);
    }
    if (stopEarly) break;
  }

  // 最终过滤
  return items.filter((a) => (a.rtime || a.ctime) * 1000 >= cutoff);
}

// ─── topics ──────────────────────────────────────────────────────────────────

cli({
  site: 'iwencai',
  name: 'topics',
  access: 'read',
  description: '浏览投研库主题板块 — 精选板块、其他板块、我的关注',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'type', type: 'str', default: 'featured', help: '板块类型: featured(精选), other(其他), subscribed(我的关注)', choices: ['featured', 'other', 'subscribed'] },
    { name: 'page', type: 'int', default: 1, help: '页码' },
    { name: 'size', type: 'int', default: 20, help: '每页数量' },
    { name: 'refresh', type: 'bool', default: false, help: '强制刷新缓存' },
  ],
  columns: ['rank', 'sub_id', 'theme_id', 'name', 'followers', 'description', 'tabs', 'url'],
  func: async (page, kwargs) => {
    const { type = 'featured', page: pageNum = 1, size = 20 } = kwargs;

    let result;
    if (type === 'featured') {
      const data = await iwencaiFetch(page, '/v1/choice/get/');
      result = { datas: data.result, total: data.result?.length || 0 };
    } else if (type === 'other') {
      const data = await iwencaiFetch(page, '/v1/page/', { params: { page: pageNum, size, type: 'other' } });
      result = data.result;
    } else {
      const data = await iwencaiFetch(page, '/v2/subscribe/page/', { params: { page: pageNum - 1, size } });
      result = data.result;
    }

    const items = result?.datas || [];
    if (!items.length) throw new CliError('EMPTY_RESULT', '没有找到板块数据');

    return items.map((item, i) => ({
      rank: (pageNum - 1) * size + i + 1,
      sub_id: item.subId || '',
      theme_id: item.themeId || '',
      name: item.themeName || '',
      followers: item.subedNum != null ? item.subedNum : 0,
      description: (item.introduction || '').replace(/\n/g, ' ').slice(0, 100),
      tabs: (item.tabs || []).map((t) => t.name).join(', '),
      url: item.url || `https://www.iwencai.com/investment-square?view=topicDetail&topicId=${item.themeId || ''}`,
    }));
  },
});

// ─── articles ────────────────────────────────────────────────────────────────

cli({
  site: 'iwencai',
  name: 'articles',
  access: 'read',
  description: '查看板块文章。支持 --topic "板块名"、--days N 只看最近 N 天',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'topic', type: 'str', help: '板块名称（如 "CPO概念"），优先于 --sub-id' },
    { name: 'sub-id', type: 'int', help: '板块的 subId，与 --topic 二选一' },
    { name: 'days', type: 'int', help: '只看最近 N 天的文章（自动翻页直到超出时间窗口）' },
    { name: 'page', type: 'int', default: 1, help: '页码（--days 模式下忽略）' },
    { name: 'size', type: 'int', default: 10, help: '每页数量（--days 模式下每页拉 50 条）' },
    { name: 'refresh', type: 'bool', default: false, help: '强制刷新板块缓存' },
  ],
  columns: ['rank', 'unique_id', 'title', 'abstract', 'source', 'time', 'url'],
  func: async (page, kwargs) => {
    const { streamId, subId, name: resolvedName } = await resolveTopic(page, kwargs);
    const days = Number(kwargs.days) || 0;
    const perPage = days ? DAYS_PER_PAGE : Math.min(50, Math.max(1, Number(kwargs.size) || 10));
    const pageNum = Math.max(1, Number(kwargs.page) || 1);

    let allItems;
    if (days > 0) {
      allItems = await fetchArticlesByDays(page, streamId, days);
    } else {
      const data = await iwencaiFetch(page, '/v1/content/page/', { params: { streamId, page: pageNum, size: perPage } });
      allItems = data.result || [];
    }

    if (!allItems.length) {
      const label = resolvedName || `subId=${subId}`;
      const hint = days ? `最近 ${days} 天内` : '';
      throw new CliError('EMPTY_RESULT', `板块「${label}」${hint}暂无文章`);
    }

    return allItems.map(mapArticleRow).map((row, i) => ({ ...row, rank: i + 1 }));
  },
});

// ─── article ─────────────────────────────────────────────────────────────────

cli({
  site: 'iwencai',
  name: 'article',
  access: 'read',
  description: '查看文章详情，包含正文、关联股票、标签',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'id', type: 'int', required: true, help: '文章的 uniqueId' },
    { name: 'type', type: 'int', default: 0, help: '文章类型' },
    { name: 'view', type: 'str', default: 'full', help: '视图: full, content, stocks, tags', choices: ['full', 'content', 'stocks', 'tags'] },
  ],
  columns: ['unique_id', 'title', 'source', 'source_url', 'time', 'summary', 'content_preview', 'stock_codes', 'stock_names', 'tags'],
  func: async (page, kwargs) => {
    const uniqueId = Number(kwargs.id);
    if (!uniqueId) throw new CliError('INVALID_ARGUMENT', '请提供 --id', 'opencli iwencai article --id 677444860');
    const type = Number(kwargs.type) || 0;
    const fmt = kwargs.view || 'full';

    const data = await iwencaiFetch(page, '/v1/detail/get/', { params: { uniqueId, type } });
    const item = data.result;
    if (!item) throw new CliError('EMPTY_RESULT', '文章不存在或无法访问');

    const sourceUrl = item.news?.sourceUrl || buildNewsUrl(uniqueId, item.rtime || item.ctime);
    const plainContent = (item.content || '')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ').trim();

    if (fmt === 'content') return [{ unique_id: uniqueId, title: item.title || '', content: plainContent }];
    if (fmt === 'stocks') {
      const stocks = item.stockInfo || [];
      if (!stocks.length) throw new CliError('EMPTY_RESULT', '该文章没有关联股票');
      return stocks.map((s, i) => ({ rank: i + 1, code: s.code || '', name: s.name || '', market: s.marketCode || s.bigMarketCode || '' }));
    }
    if (fmt === 'tags') {
      const tags = item.tagInfo || [];
      if (!tags.length) throw new CliError('EMPTY_RESULT', '该文章没有标签');
      return tags.map((t, i) => ({ rank: i + 1, id: t.id, name: t.name }));
    }

    const stockCodes = (item.stockInfo || []).map((s) => `${s.name}(${s.code})`).join(', ');
    const tagNames = (item.tagInfo || []).map((t) => t.name).join(', ');
    const contentPreview = plainContent.slice(0, 200) + (plainContent.length > 200 ? '...' : '');

    return [{
      unique_id: uniqueId, title: item.title || '',
      source: (item.source || item.news?.source || ''), source_url: sourceUrl,
      time: formatTime(item.rtime || item.ctime),
      summary: (item.summary || '').replace(/\n/g, ' ').trim(),
      content_preview: contentPreview, stock_codes: stockCodes, stock_names: stockCodes, tags: tagNames,
    }];
  },
});

// ─── follow ──────────────────────────────────────────────────────────────────

cli({
  site: 'iwencai',
  name: 'follow',
  access: 'write',
  description: '关注或取消关注板块。支持 --topic "板块名" 或 --sub-id',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'topic', type: 'str', help: '板块名称，优先于 --sub-id' },
    { name: 'sub-id', type: 'int', help: '板块 subId，与 --topic 二选一' },
    { name: 'action', type: 'str', default: 'subscribe', help: 'subscribe / unsubscribe', choices: ['subscribe', 'unsubscribe'] },
    { name: 'refresh', type: 'bool', default: false, help: '强制刷新缓存' },
  ],
  columns: ['action', 'sub_id', 'name', 'status'],
  func: async (page, kwargs) => {
    const { subId, name: resolvedName } = await resolveTopic(page, kwargs);
    const action = kwargs.action || 'subscribe';

    await iwencaiFetch(page, `/v1/${action}/`, { params: { subId } });

    return [{ action: action === 'subscribe' ? '已关注' : '已取消关注', sub_id: subId, name: resolvedName || '', status: 'OK' }];
  },
});
