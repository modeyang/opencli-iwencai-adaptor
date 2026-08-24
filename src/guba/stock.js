// ~/.opencli/clis/guba/stock.js
// 东方财富股吧 — 个股股吧适配器
// 命令: stock-list / stock-post / stock-sentiment

import { cli, Strategy } from '@jackwener/opencli/registry';
import {
  ArgumentError,
  EmptyResultError,
  CommandExecutionError,
} from '@jackwener/opencli/errors';

const DOMAIN = 'guba.eastmoney.com';

function padCode(input) {
  const s = String(input).trim();
  return s.length >= 6 ? s : s.padStart(6, '0');
}

// ======================== stock-list ========================
cli({
  site: 'guba',
  name: 'stock-list',
  access: 'read',
  description: '个股股吧帖子列表：从 SSR 内嵌 article_list 提取',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'code', type: 'string', required: true, help: '股票代码（如 001269）' },
    { name: 'type', type: 'string', default: 'all', help: 'all/hot/essence' },
    { name: 'page', type: 'int', default: 1, help: '页码' },
  ],
  columns: ['postId','title','author','publishTime','readCount','replyCount','isHot','isEssence'],
  func: async (page, kwargs) => {
    const { code, type = 'all', page: pg = 1 } = kwargs;
    const stock = padCode(code);
    if (!['hot','essence','all'].includes(type)) {
      throw new ArgumentError('--type 只能是 hot/essence/all');
    }

    const pageSuffix = pg > 1 ? `_${pg}` : '';
    const url = `https://guba.eastmoney.com/list,${stock}${pageSuffix}.html`;

    await page.goto(url);
    await page.wait('time 2000');

    const data = await page.evaluate(() => {
      if (typeof article_list === 'undefined' || !article_list.re) {
        return { error: 'article_list 数据未找到' };
      }
      const re = article_list.re || [];
      return {
        list: re.map(p => ({
          postId: String(p.post_id),
          title: String(p.post_title || '').trim(),
          author: String(p.user_nickname || ''),
          publishTime: new Date(p.post_publish_time).getTime(),
          readCount: Number(p.post_click_count || 0),
          replyCount: Number(p.post_comment_count || 0),
          isHot: Number(p.post_click_count || 0) > 500,
          isEssence: Boolean(p.post_type === 3 || p.post_type === 20),
        })),
      };
    });

    if (data.error) throw new CommandExecutionError(data.error);

    let filtered = data.list;
    if (type === 'hot') filtered = filtered.filter(p => p.isHot);
    else if (type === 'essence') filtered = filtered.filter(p => p.isEssence);

    if (!filtered.length) {
      throw new EmptyResultError(`个股 ${stock} 暂无${type === 'all' ? '' : type}帖子 (page=${pg})`);
    }

    return filtered;
  }
});

// ======================== stock-post ========================
cli({
  site: 'guba',
  name: 'stock-post',
  access: 'read',
  description: '帖子详情：正文+评论',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'id', type: 'string', required: true, help: '帖子ID' },
    { name: 'code', type: 'string', required: false, help: '股票代码（可选，默认自动匹配）' },
  ],
  columns: ['postId','title','author','publishTime','body','readCount','replyCount','replies'],
  func: async (page, kwargs) => {
    const { id, code } = kwargs;
    const stock = code ? padCode(code) : '001269';
    const url = `https://guba.eastmoney.com/news,${stock},${id}.html`;

    await page.goto(url);
    await page.wait('time 3000');

    const result = await page.evaluate((postId) => {
      const bodyText = document.body.innerText;
      const lines = bodyText.split('\n').map(l => l.trim()).filter(l => l);

      // 找 "返回XX吧" 之后的内容边界
      let startIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('返回') && lines[i].includes('吧')) {
          startIdx = i + 1;
          break;
        }
      }
      if (startIdx < 0) startIdx = 0;

      // 提取作者和时间（前两行非元数据）
      let author = '', publishTime = '';
      let contentIdx = startIdx;
      
      // 跳过元数据行找正文起始
      const metaPatterns = [
        /^\d{4}[-/]\d{2}[-/]\d{2}/,  // 日期
        /^来自/,                         // 地点
        /^\d{1,3}$/,                     // 数字 (阅读/回复数)
      ];
      
      // 从 startIdx 开始：第1行=作者，第2行=时间，然后跳过元数据
      author = (startIdx < lines.length) ? lines[startIdx] : '';
      publishTime = (startIdx + 1 < lines.length) ? lines[startIdx + 1] : '';
      
      // 跳过作者行和时间行，以及后续元数据
      contentIdx = startIdx + 2;  // 跳过作者和时间
      while (contentIdx < lines.length) {
        const line = lines[contentIdx];
        if (metaPatterns.some(p => p.test(line)) || line === '收藏' || line === '评论' || line.startsWith('分享到')) {
          contentIdx++;
        } else {
          break;
        }
      }

      // 找正文结束位置（"网友评论" 或 "全部评论" 之前）
      let endIdx = lines.length;
      for (let i = contentIdx; i < lines.length; i++) {
        if (lines[i].includes('网友评论') || lines[i].match(/^全部评论/) || lines[i].match(/^\d+人评论/)) {
          endIdx = i;
          break;
        }
      }

      // 提取正文（跳过广告和元数据行）
      const bodyLines = [];
      for (let i = contentIdx; i < endIdx; i++) {
        const line = lines[i];
        if (line.includes('东方财富证券') || line.includes('一站式开户') || line.includes('开户即送')) continue;
        if (line.includes('炒股第一步') || line.includes('四大权益')) continue;
        if (line.startsWith('本文提到')) continue;
        if (line.startsWith('郑重声明')) continue;
        if (line === '收藏' || line.startsWith('分享到') || line === '举报') continue;
        bodyLines.push(line);
      }
      const body = bodyLines.join('\n').trim();

      // 提取评论（在 "全部评论" 之后）
      const comments = [];
      let commentStart = -1;
      for (let i = endIdx; i < lines.length; i++) {
        if (lines[i].match(/^全部评论/) || lines[i].includes('网友评论')) {
          commentStart = i + 1;
          break;
        }
      }

      if (commentStart > 0) {
        // 跳过 "只看作者" "最新" 等过滤标签
        let ci = commentStart;
        while (ci < lines.length && (lines[ci] === '只看作者' || lines[ci] === '最新' || lines[ci] === '最早')) {
          ci++;
        }
        // 简单提取：每个评论块是 作者 / 时间 / 内容
        for (let i = ci; i < lines.length; i++) {
          const line = lines[i];
          if (line.match(/^\d{4}[-/]\d{2}[-/]\d{2}/)) {
            // 这是评论的时间行，作者在上一行
            const cAuthor = i > ci ? lines[i - 1] : '';
            const cTime = line;
            const cContent = (i + 1 < lines.length) ? lines[i + 1] : '';
            if (cAuthor && cContent && !cAuthor.includes('评论') && !cAuthor.includes('发布')) {
              comments.push({
                author: cAuthor,
                time: cTime,
                content: cContent,
                floor: comments.length + 1,
              });
            }
          }
        }
      }

      return {
        postId: String(postId),
        title: document.title.split('_')[0]?.trim() || '',
        author, publishTime, body,
        readCount: 0,
        replyCount: comments.length,
        replies: comments.slice(0, 50),
      };
    }, id);

    if (!result.body || result.body.length < 2) {
      throw new EmptyResultError(`帖子 ${id} 不存在或无法解析`);
    }

    return [result];
  }
});

// ======================== stock-sentiment ========================
cli({
  site: 'guba',
  name: 'stock-sentiment',
  access: 'read',
  description: '个股多空看板情绪指标',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'code', type: 'string', required: true, help: '股票代码（如 001269）' },
  ],
  columns: ['stockCode','stockName','longRatio','shortRatio','neutralRatio','sentimentScore','totalVotes','updateTime'],
  func: async (page, kwargs) => {
    const stock = padCode(kwargs.code);
    const url = `https://guba.eastmoney.com/list,${stock}.html`;

    await page.goto(url);
    await page.wait('time 3000');

    const sentiment = await page.evaluate((stockCode) => {
      // 精确查找多空看盘区域的百分比
      let longPct = null, shortPct = null;
      let stockName = '';

      // 方法1: 通过 DOM 查找多空看盘容器内的所有百分比
      const allElements = [...document.querySelectorAll('*')];
      for (const el of allElements) {
        if (el.children.length === 0 && el.textContent?.trim() === '多空看盘') {
          // 找到多空看盘标题，向上找到容器，再搜百分比
          let container = el.parentElement;
          for (let depth = 0; depth < 5 && container; depth++) {
            const text = container.textContent || '';
            const pcts = [...text.matchAll(/(\d+\.?\d*)\s*%/g)];
            if (pcts.length >= 2) {
              longPct = parseFloat(pcts[0][1]) / 100;
              shortPct = parseFloat(pcts[1][1]) / 100;
              break;
            }
            container = container.parentElement;
          }
          break;
        }
      }

      // 方法2: fallback 文本扫描
      if (longPct === null) {
        const bodyText = document.body.innerText;
        const lines = bodyText.split('\n').map(l => l.trim());
        for (let i = 0; i < lines.length; i++) {
          if (lines[i] === '多空看盘') {
            // 收集后续 5 行的所有百分比
            const pcts = [];
            for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
              const matches = [...lines[j].matchAll(/(\d+\.?\d*)\s*%/g)];
              pcts.push(...matches.map(m => parseFloat(m[1])));
            }
            if (pcts.length >= 2) {
              longPct = pcts[0] / 100;
              shortPct = pcts[1] / 100;
            }
            break;
          }
        }
      }

      const titleMatch = document.title.match(/^(.+?)\s*\(\d{6}\)/);
      if (titleMatch) stockName = titleMatch[1];

      return { stockCode, stockName, longRatio: longPct, shortRatio: shortPct };
    }, stock);

    if (sentiment.longRatio === null || sentiment.shortRatio === null) {
      throw new EmptyResultError(`个股 ${stock} 暂无多空看板数据`);
    }

    return [{
      stockCode: sentiment.stockCode,
      stockName: sentiment.stockName,
      longRatio: Math.round(sentiment.longRatio * 10000) / 10000,
      shortRatio: Math.round(sentiment.shortRatio * 10000) / 10000,
      neutralRatio: Math.round(Math.max(0, 1 - sentiment.longRatio - sentiment.shortRatio) * 10000) / 10000,
      sentimentScore: sentiment.longRatio,
      totalVotes: 0,
      updateTime: Date.now(),
    }];
  }
});
