import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';

const DOMAIN = 'robo.datayes.com';
const GW_BASE = 'https://gw.datayes.com';
const CACHE_FILE = join(homedir(), '.opencli', 'cache', 'robo-report-types.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// 导航复用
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
  return rawFetch(page, url);
}

async function rawFetch(page, url) {
  let data;
  try {
    data = await page.evaluate(`(async () => {
      const res = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      if (!res.ok) {
        return { __httpError: res.status, message: json?.message || text.slice(0, 200) };
      }
      return json || { __malformed: true, message: 'invalid JSON' };
    })()`);
  } catch (err) {
    throw new CommandExecutionError(`萝卜投研请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (data?.__httpError) {
    const status = data.__httpError;
    if (status === 401 || status === 403) {
      throw new AuthRequiredError(DOMAIN, '需要登录 — 请在 Chrome 中登录 robo.datayes.com');
    }
    throw new CommandExecutionError(`萝卜投研 API 错误 (HTTP ${status}): ${data.message || ''}`);
  }
  if (data?.__malformed) throw new CommandExecutionError('萝卜投研返回了无效的 JSON');
  if (data?.code === -1) return data;
  if (data?.code !== 1) {
    throw new CommandExecutionError(`萝卜投研 API 错误: ${data?.message || data?.code}`);
  }
  return data;
}

async function roboFetchBatch(page, requests) {
  await ensureNav(page);
  const urls = requests.map((r) => `${GW_BASE}${r.path}${toQueryString(r.params)}`);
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
          if (!res.ok) return { __httpError: res.status, message: json?.message || text.slice(0, 200) };
          return json || { __malformed: true, message: 'invalid JSON' };
        } catch (e) {
          return { __fetchError: e.message };
        }
      }));
      return results;
    })()`);
  } catch (err) {
    throw new CommandExecutionError(`萝卜投研批量请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = [];
  for (const data of results) {
    if (data?.__fetchError) throw new CommandExecutionError(`萝卜投研请求失败: ${data.__fetchError}`);
    if (data?.__httpError) {
      const status = data.__httpError;
      if (status === 401 || status === 403) throw new AuthRequiredError(DOMAIN, '需要登录');
      throw new CommandExecutionError(`API (HTTP ${status}): ${data.message || ''}`);
    }
    if (data?.__malformed) throw new CommandExecutionError('无效 JSON');
    if (data?.code === -1) { parsed.push(data); continue; }
    if (data?.code !== 1) throw new CommandExecutionError(`API: ${data?.message || data?.code}`);
    parsed.push(data);
  }
  return parsed;
}

function formatDate(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateNum(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

// ─── 缓存模块 ────────────────────────────────────────────────────────────────

function loadCacheFromDisk() {
  try {
    if (!existsSync(CACHE_FILE)) return null;
    const raw = readFileSync(CACHE_FILE, 'utf-8');
    const data = JSON.parse(raw);
    if (!data?.updated_at || !data?.types) return null;
    if (Date.now() - data.updated_at > CACHE_TTL_MS) return null;
    return data;
  } catch { return null; }
}

function saveCacheToDisk(typeList) {
  const map = {};
  for (const item of typeList) {
    const name = item.reportType;
    if (!name || map[name]) continue;
    map[name] = {
      reportType: item.reportTypeAlias || item.reportType,
      subTypes: (item.reportSubType || []).join(','),
    };
  }
  try {
    mkdirSync(dirname(CACHE_FILE), { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify({ updated_at: Date.now(), types: map }, null, 2));
  } catch { /* 磁盘写入失败降级 */ }
}

let _memCache = null;

async function getTypeCache(page, forceRefresh) {
  if (!forceRefresh && _memCache?.types && Object.keys(_memCache.types).length > 0) {
    return _memCache.types;
  }
  const disk = !forceRefresh ? loadCacheFromDisk() : null;
  if (disk) { _memCache = disk; return disk.types; }
  const data = await roboFetch(page, '/rrp_adventure/researchQuickReport/getReportClassification');
  const typeList = data.data || [];
  if (!typeList.length) throw new CommandExecutionError('无法获取研报分类数据');
  saveCacheToDisk(typeList);
  const map = {};
  for (const item of typeList) {
    const name = item.reportType;
    if (!name || map[name]) continue;
    map[name] = {
      reportType: item.reportTypeAlias || item.reportType,
      subTypes: (item.reportSubType || []).join(','),
    };
  }
  _memCache = { updated_at: Date.now(), types: map };
  return map;
}

function lookupType(cache, name) {
  const n = String(name).trim();
  if (!n) return null;
  if (cache[n]) return cache[n];
  const keys = Object.keys(cache);
  const prefix = keys.find((k) => k.startsWith(n));
  if (prefix) return cache[prefix];
  const contains = keys.find((k) => k.includes(n));
  if (contains) return cache[contains];
  return null;
}

// ─── report types ─────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'types',
  access: 'read',
  description: '查看研报分类体系（13 大类及子类型），首次执行自动建立缓存',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'refresh', type: 'bool', default: false, help: '强制刷新缓存' },
  ],
  columns: ['report_type', 'type_name', 'sub_types'],
  func: async (page, kwargs) => {
    const forceRefresh = Boolean(kwargs.refresh);
    const cache = await getTypeCache(page, forceRefresh);
    const entries = Object.entries(cache);
    if (!entries.length) throw new CommandExecutionError('研报类型为空');
    return entries.map(([name, info]) => ({
      report_type: info.reportType,
      type_name: name,
      sub_types: info.subTypes || '',
    })).sort((a, b) => a.type_name.localeCompare(b.type_name, 'zh'));
  },
});

// ─── report search ───────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'search',
  access: 'read',
  description: '搜索研报。支持关键词、类型、行业、机构、股票、时间范围',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'query', type: 'str', default: '', help: '搜索关键词' },
    { name: 'type', type: 'str', default: '', help: '研报类型名称（如"行业研究"），使用缓存解析' },
    { name: 'sub-type', type: 'str', default: '', help: '子类型' },
    { name: 'industry', type: 'str', default: '', help: '行业' },
    { name: 'org', type: 'str', default: '', help: '机构名称' },
    { name: 'stock', type: 'str', default: '', help: '股票代码（如 000001）' },
    { name: 'days', type: 'int', default: 365, help: '只看最近 N 天' },
    { name: 'page', type: 'int', default: 1, help: '页码' },
    { name: 'size', type: 'int', default: 20, help: '每页数量' },
    { name: 'refresh', type: 'bool', default: false, help: '强制刷新类型缓存' },
  ],
  columns: ['id', 'title', 'abstract', 'org_name', 'author', 'report_type', 'sub_type', 'industry', 'publish_time', 'page_count', 'rating', 'img_url'],
  func: async (page, kwargs) => {
    const query = String(kwargs.query || '');
    const typeName = String(kwargs.type || '');
    const subType = String(kwargs['sub-type'] || '');
    const industry = String(kwargs.industry || '');
    const orgName = String(kwargs.org || '');
    const stockCode = String(kwargs.stock || '');
    const days = Number(kwargs.days) || 0;
    const pageNum = Math.max(1, Number(kwargs.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(kwargs.size) || 20));

    const now = new Date();
    const pubEnd = formatDateNum(now);
    const pubStart = days > 0
      ? formatDateNum(new Date(now.getTime() - days * 86400000))
      : formatDateNum(new Date(now.getTime() - 365 * 10 * 86400000));

    let reportType = '';
    if (typeName) {
      const cache = await getTypeCache(page, Boolean(kwargs.refresh));
      const found = lookupType(cache, typeName);
      if (!found) {
        const available = Object.keys(cache).slice(0, 10).join(', ');
        throw new CliError('INVALID_ARGUMENT',
          `未找到研报类型「${typeName}」，可用: ${available}...`,
          'opencli robo types');
      }
      reportType = found.reportType;
    }

    const params = {};
    params.type = 'EXTERNAL_REPORT';
    params.pageNow = pageNum;
    params.pageSize = pageSize;
    params.query = query || '';
    params.reportType = reportType || 'OTHER,BOND,MORNING,MACRO,INDUSTRY,COMPANY,INVESTMENT,FUND,FUTURES,OPTIONS,CURRENCY,FINANCIAL,BOARD';
    if (subType) params.reportSubType = subType;
    if (industry) params.industry = industry;
    if (orgName) params.orgName = orgName;
    if (stockCode) params.secCodeList = stockCode;
    params.pubTimeStart = pubStart;
    params.pubTimeEnd = pubEnd;
    params.sortOrder = 'desc';
    params.isOptional = 'false';

    const data = await roboFetch(page, '/rrp_adventure/web/search', { params });
    const list = data.data?.list || [];
    if (!list.length) throw new CliError('EMPTY_RESULT', '未找到匹配的研报');

    return list.map((item) => {
      const d = item.data || {};
      return {
        id: d.id || '',
        title: d.title || '',
        abstract: (d.abstractText || '').replace(/\n/g, ' ').slice(0, 200),
        org_name: d.orgName || '',
        author: d.author || '',
        report_type: d.reportType || '',
        sub_type: d.reportSubType || '',
        industry: d.industryName || '',
        publish_time: d.publishTime || '',
        page_count: d.pageCount || 0,
        rating: d.ratingContent || '',
        img_url: d.imgUrl || '',
      };
    });
  },
});

// ─── report detail ───────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'detail',
  access: 'read',
  description: '查看研报情绪与核心观点',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'id', type: 'int', required: true, help: '研报 ID' },
  ],
  columns: ['report_id', 'title', 'content'],
  func: async (page, kwargs) => {
    const reportId = Number(kwargs.id);
    if (!reportId) throw new CliError('INVALID_ARGUMENT', '请提供 --id（研报 ID）', 'opencli robo detail --id 8922601');
    const data = await roboFetch(page, '/rrp_adventure/researchQuickReport/getReportSentiment', { params: { reportId } });
    // API returns code: -1 "no data" when report has no sentiment
    if (!data.data || !Array.isArray(data.data)) throw new CliError('EMPTY_RESULT', '该研报暂无情绪数据');
    const items = data.data;
    if (!items.length) throw new CliError('EMPTY_RESULT', '该研报暂无情绪数据');
    return items.map((item) => ({
      report_id: item.reportId || reportId,
      title: item.title || '',
      content: (item.content || '').slice(0, 500),
    }));
  },
});

// ─── report sentiment ────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'sentiment',
  access: 'read',
  description: '\u67e5\u770b\u80a1\u7968\u7814\u62a5\u60c5\u7eea\u8d8b\u52bf',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'stock', type: 'str', required: true, help: '\u80a1\u7968\u4ee3\u7801\uff08\u5982 301115\uff09' },
    { name: 'days', type: 'int', default: 365, help: '\u65f6\u95f4\u8303\u56f4\uff08\u5929\uff09' },
  ],
  columns: ['date', 'sentiment', 'ma30', 'negative', 'total', 'inflection'],
  func: async (page, kwargs) => {
    const stockId = String(kwargs.stock || '').trim();
    if (!stockId) throw new CliError('INVALID_ARGUMENT', '\u8bf7\u63d0\u4f9b --stock\uff08\u80a1\u7968\u4ee3\u7801\uff09', 'opencli robo sentiment --stock 301115');
    const days = Math.max(30, Math.min(365, Number(kwargs.days) || 365));
    const now = new Date();
    const to = formatDateNum(now);
    const from = formatDateNum(new Date(now.getTime() - days * 86400000));

    const data = await roboFetch(page, '/rrp_adventure/report-quickly-glance/stock-sentiments', {
      params: { stockId, from, to, isPopover: 'true' },
    });
    const items = data.data || [];
    if (!items.length) throw new CliError('EMPTY_RESULT', `\u80a1\u7968 ${stockId} \u6682\u65e0\u60c5\u7eea\u6570\u636e`);
    return items.map((item) => ({
      date: item.date || '',
      sentiment: item.sentiment != null ? item.sentiment : '',
      ma30: item.ma30 != null ? item.ma30 : '',
      negative: item.negative != null ? item.negative : '',
      total: item.total != null ? item.total : '',
      inflection: item.positiveInflectedPoint ? '+' : item.negativeInflectedPoint ? '-' : '',
    }));
  },
});

// ─── report hot ──────────────────────────────────────────────────────────────

cli({
  site: 'robo',
  name: 'hot',
  access: 'read',
  description: '\u70ed\u95e8\u7814\u62a5\u7edf\u8ba1',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  args: [
    { name: 'type', type: 'str', default: '\u884c\u4e1a\u7814\u7a76', help: '\u7814\u62a5\u7c7b\u578b\u540d\u79f0' },
    { name: 'days', type: 'int', default: 7, help: '\u65f6\u95f4\u8303\u56f4\uff08\u5929\uff09' },
    { name: 'size', type: 'int', default: 6, help: '\u8fd4\u56de\u6570\u91cf' },
  ],
  columns: ['type', 'begin_date', 'end_date', 'report_count'],
  func: async (page, kwargs) => {
    const typeName = String(kwargs.type || '\u884c\u4e1a\u7814\u7a76').trim();
    const daysNum = Math.max(1, Number(kwargs.days) || 7);
    const pageSize = Math.min(20, Math.max(1, Number(kwargs.size) || 6));
    const now = new Date();
    const endDate = formatDateNum(now);
    const beginDate = formatDateNum(new Date(now.getTime() - daysNum * 86400000));

    const data = await roboFetch(page, '/rrp_adventure/web/externalReport/hotResearchStat', {
      params: { type: encodeURIComponent(typeName), pageSize, beginDate, endDate },
    });
    const items = data.data;
    if (!items) throw new CliError('EMPTY_RESULT', `\u6682\u65e0\u300c${typeName}\u300d\u70ed\u95e8\u7814\u62a5\u7edf\u8ba1`);
    return [{
      type: typeName,
      begin_date: beginDate,
      end_date: endDate,
      report_count: Array.isArray(items) ? items.length : 0,
    }];
  },
});
