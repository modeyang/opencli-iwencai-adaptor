// ~/.opencli/clis/guba/search.js
// 东方财富股吧 — 跨吧搜索
// 策略: guba 原生搜索页返回硬编码模板数据，因此采用个股吧内搜索 + 客户端过滤

import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError, EmptyResultError, CommandExecutionError } from '@jackwener/opencli/errors';

function padCode(input) {
  const s = String(input).trim();
  return s.length >= 6 ? s : s.padStart(6, '0');
}

// ======================== search ========================
cli({
  site: 'guba',
  name: 'search',
  access: 'read',
  description: '股吧帖子搜索（在指定股票吧内按关键词筛选）',
  domain: 'guba.eastmoney.com',
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'keyword', type: 'string', required: true, help: '搜索关键词（支持空格分词，匹配标题）' },
    { name: 'code', type: 'string', required: true, help: '股票代码（限定搜索范围）' },
    { name: 'page', type: 'int', default: 1, help: '页码' },
    { name: 'maxPages', type: 'int', default: 3, help: '最大翻页数（每页80条）' },
  ],
  columns: ['postId','title','author','stockCode','stockName','readCount','replyCount','publishTime','matchScore'],
  func: async (page, kwargs) => {
    const { keyword, code, page: pg = 1, maxPages = 3 } = kwargs;
    if (!keyword) throw new ArgumentError('--keyword 不能为空');
    if (!code) throw new ArgumentError('--code 不能为空（需指定搜索的股票吧）');

    const stock = padCode(code);
    const keywords = keyword.split(/\s+/).filter(k => k.length > 0).map(k => k.toLowerCase());
    const results = [];
    let stockName = '';

    // 遍历多页
    for (let p = 1; p <= Math.min(maxPages, 5); p++) {
      const pageSuffix = p > 1 ? `_${p}` : '';
      const url = `https://guba.eastmoney.com/list,${stock}${pageSuffix}.html`;

      await page.goto(url);
      await page.wait('time 1500');

      const pageData = await page.evaluate(({ kw, stockCode }) => {
        if (typeof article_list === 'undefined' || !article_list.re) {
          return { error: 'article_list 未找到' };
        }

        const re = article_list.re || [];
        const name = (typeof article_list !== 'undefined' && article_list.bar_name) || '';

        // 客户端关键词匹配
        const matches = re
          .map(p => {
            const title = String(p.post_title || '');
            const titleLower = title.toLowerCase();

            // 标题关键词匹配
            let matchScore = 0;
            for (const k of kw) {
              if (titleLower.includes(k)) matchScore += 10;
            }
            return { p, matchScore, title };
          })
          .filter(m => m.matchScore > 0)
          .sort((a, b) => b.matchScore - a.matchScore)
          .map(m => ({
            postId: String(m.p.post_id),
            title: m.title,
            author: String(m.p.user_nickname || ''),
            stockCode: String(stockCode),
            stockName: String(m.p.stockbar_name || name || ''),
            readCount: Number(m.p.post_click_count || 0),
            replyCount: Number(m.p.post_comment_count || 0),
            publishTime: new Date(m.p.post_publish_time).getTime(),
            matchScore: m.matchScore,
          }));

        return { name, matches, total: article_list.count };
      }, { kw: keywords, stockCode: stock });

      if (pageData.error) throw new CommandExecutionError(pageData.error);
      if (pageData.name && !stockName) stockName = pageData.name;

      results.push(...pageData.matches);

      // 如果这页没有结果，停止翻页
      if (pageData.matches.length === 0) break;
    }

    if (!results.length) {
      throw new EmptyResultError(
        `在${stockName || stock}吧未找到含"${keyword}"的帖子（已搜索${Math.min(maxPages, 5)}页共${results.length > 0 ? results.length : 0}条）`
      );
    }

    // 去重（按 postId）
    const seen = new Set();
    const deduped = results.filter(r => {
      if (seen.has(r.postId)) return false;
      seen.add(r.postId);
      return true;
    });

    // 分页返回
    const pageSize = 80;
    const start = (pg - 1) * pageSize;
    return deduped.slice(start, start + pageSize);
  }
});

// ======================== search-hot ========================
cli({
  site: 'guba',
  name: 'search-hot',
  access: 'read',
  description: '在热门个股吧中搜索帖子（自动从首页获取热门吧列表）',
  domain: 'guba.eastmoney.com',
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'keyword', type: 'string', required: true, help: '搜索关键词' },
    { name: 'limit', type: 'int', default: 5, help: '搜索热门吧数量（默认前5个）' },
  ],
  columns: ['postId','title','author','stockCode','stockName','readCount','replyCount','publishTime','matchScore'],
  func: async (page, kwargs) => {
    const { keyword, limit = 5 } = kwargs;
    if (!keyword) throw new ArgumentError('--keyword 不能为空');

    // 步骤1: 从首页获取热门个股吧代码列表
    await page.goto('https://guba.eastmoney.com/');
    await page.wait('time 2000');

    const hotBars = await page.evaluate(() => {
      const items = [];
      const bodyText = document.body.innerText;
      // 格式: N. 股票名吧 XX.XX%
      const regex = /(\d+)\.\s+(.+?)吧\s+[\d.]+%/g;
      let match;
      while ((match = regex.exec(bodyText)) !== null) {
        items.push({ rank: parseInt(match[1], 10), name: match[2].trim() });
      }
      return items;
    });

    if (!hotBars.length) throw new EmptyResultError('无法获取热门个股吧列表');

    // 步骤2: 获取前 N 个热门吧的代码（根据吧名推断）
    // 注：从 article_list.bar_name 推断代码需要额外步骤，这里用名称标记
    const targetBars = hotBars.slice(0, Math.min(limit, hotBars.length));
    const keywords = keyword.split(/\s+/).filter(k => k.length > 0).map(k => k.toLowerCase());
    const allResults = [];

    // 步骤3: 逐个热门吧搜索
    // 已知股票代码映射（热门吧名 → 代码）
    const knownCodes = {
      '铜冠铜箔': '301217', '铜陵有色': '000630', '洛阳钼业': '603993',
      '云南锗业': '002428', '风华高科': '000636', '生益科技': '600183',
      '诺德股份': '600110', '亿纬锂能': '300014', '金钼股份': '601958',
      '中钨高新': '000657', '太辰光': '300570', '中国巨石': '600176',
    };

    for (const bar of targetBars) {
      const stockCode = knownCodes[bar.name];
      if (!stockCode) continue;

      // 在该吧搜索关键词
      const barUrl = `https://guba.eastmoney.com/list,${stockCode}.html`;
      await page.goto(barUrl);
      await page.wait('time 1500');

      const pageData = await page.evaluate(({ kw, stockCode }) => {
        if (typeof article_list === 'undefined' || !article_list.re) return { matches: [] };

        const re = article_list.re || [];
        const name = article_list.bar_name || '';
        const matches = re
          .map(p => {
            const title = String(p.post_title || '');
            const tl = title.toLowerCase();
            let score = 0;
            for (const k of kw) {
              if (tl.includes(k)) score += 10;
            }
            return { p, score };
          })
          .filter(m => m.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 10)  // 每个吧最多10条
          .map(m => ({
            postId: String(m.p.post_id),
            title: String(m.p.post_title || ''),
            author: String(m.p.user_nickname || ''),
            stockCode: String(stockCode),
            stockName: String(name || ''),
            readCount: Number(m.p.post_click_count || 0),
            replyCount: Number(m.p.post_comment_count || 0),
            publishTime: new Date(m.p.post_publish_time).getTime(),
            matchScore: m.score,
          }));

        return { matches };
      }, { kw: keywords, stockCode });

      allResults.push(...(pageData.matches || []));
    }

    if (!allResults.length) {
      throw new EmptyResultError(`在${targetBars.length}个热门吧中未找到含"${keyword}"的帖子`);
    }

    // 去重排序
    const seen = new Set();
    const deduped = allResults
      .filter(r => { if (seen.has(r.postId)) return false; seen.add(r.postId); return true; })
      .sort((a, b) => b.matchScore - a.matchScore);

    return deduped;
  }
});
