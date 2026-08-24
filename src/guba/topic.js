// ~/.opencli/clis/guba/topic.js
// 东方财富股吧 — 话题广场适配器
// 命令: topic-list / topic-feed

import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError, EmptyResultError, CommandExecutionError } from '@jackwener/opencli/errors';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DOMAIN = 'gubatopic.eastmoney.com';
const CACHE_FILE = join(homedir(), '.opencli', 'cache', 'guba-topics.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// ======================== topic-list ========================
cli({
  site: 'guba',
  name: 'topic-list',
  access: 'read',
  description: '热门话题列表',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'page', type: 'int', default: 1, help: '页码' },
    { name: 'refresh', type: 'boolean', default: false, help: '强制刷新缓存' },
  ],
  columns: ['topicId','title','description','discussCount','viewCount','relatedStocks','url'],
  func: async (page, kwargs) => {
    const { page: pg = 1, refresh = false } = kwargs;

    // 查缓存（仅 page=1 时）
    if (pg === 1 && !refresh) {
      try {
        if (existsSync(CACHE_FILE)) {
          const cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
          if (Date.now() - cache.updated_at < CACHE_TTL_MS && cache.topics?.length > 0) {
            return cache.topics;
          }
        }
      } catch (_) {}
    }

    const url = 'https://gubatopic.eastmoney.com/';
    await page.goto(url);
    await page.wait('time 3000');

    const topics = await page.evaluate(() => {
      const items = [];
      // 话题格式: #标题# \n 描述 \n 关联股 \n 讨论数:XX 浏览:XX
      const bodyText = document.body.innerText;
      const blocks = bodyText.split(/#[^#]+#/);
      
      // 用正则匹配每个话题块: #标题# ... 讨论数：XX 浏览：XX
      const regex = /#([^#]+)#\s*\n?\s*([\s\S]*?)\s*讨论数[：:](\d+[\d.]*万?)\s*浏览[：:](\d+[\d.]*万?)/g;
      let match;
      while ((match = regex.exec(bodyText)) !== null) {
        const title = match[1].trim();
        const descBlock = match[2].trim();
        const discussStr = match[3];
        const viewStr = match[4];
        
        // 提取描述（在"关联股"之前）
        const descParts = descBlock.split('关联股');
        const description = descParts[0]?.replace(/\s*收藏\s*/g, '').trim() || '';
        
        // 提取关联股
        let relatedStocks = '';
        if (descParts[1]) {
          relatedStocks = descParts[1].split('\n').slice(0, 5)
            .map(s => s.trim()).filter(Boolean).join(', ');
        }
        
        // 解析数字
        const parseCount = (s) => {
          s = String(s).replace(/,/g, '');
          if (s.endsWith('万')) return parseFloat(s) * 10000;
          return parseInt(s, 10) || 0;
        };

        items.push({
          topicId: '', // 从 URL 提取
          title,
          description: description.slice(0, 500),
          discussCount: parseCount(discussStr),
          viewCount: parseCount(viewStr),
          relatedStocks,
          url: '',
        });
      }

      // 补充 topicId（从页面链接提取）
      const links = [...document.querySelectorAll('a[href*="htid="]')];
      items.forEach((item, i) => {
        if (links[i]) {
          const href = links[i].href;
          const htidMatch = href.match(/htid=(\d+)/);
          if (htidMatch) {
            item.topicId = htidMatch[1];
            item.url = href;
          }
        }
      });

      return items;
    });

    if (!topics.length) throw new EmptyResultError('暂无话题');

    // 写缓存
    if (pg === 1) {
      try { writeFileSync(CACHE_FILE, JSON.stringify({ updated_at: Date.now(), topics }, null, 2)); } catch (_) {}
    }

    return topics;
  }
});

// ======================== topic-feed ========================
cli({
  site: 'guba',
  name: 'topic-feed',
  access: 'read',
  description: '话题下帖子列表',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  args: [
    { name: 'id', type: 'string', required: true, help: '话题ID (htid)' },
    { name: 'page', type: 'int', default: 1, help: '页码' },
  ],
  columns: ['postId','title','author','publishTime','readCount','replyCount'],
  func: async (page, kwargs) => {
    const { id, page: pg = 1 } = kwargs;
    const url = `https://gubatopic.eastmoney.com/topic_v3.html?htid=${id}`;

    await page.goto(url);
    await page.wait('time 3000');

    const posts = await page.evaluate(() => {
      const items = [];
      // 找帖子列表：每个帖子项有阅读数、评论数、标题链接
      const bodyText = document.body.innerText;
      
      // 尝试匹配帖子模式：阅读数 评论数 标题
      const regex = /(\d+)\s*\n?\s*(\d+)\s*\n?\s*([^\d\n][^\n]{2,100})/g;
      let match;
      while ((match = regex.exec(bodyText)) !== null) {
        const readCount = parseInt(match[1], 10);
        const replyCount = parseInt(match[2], 10);
        const title = match[3].trim();
        if (title.length > 2 && !title.includes('东方财富')) {
          items.push({
            postId: '',
            title,
            author: '',
            publishTime: 0,
            readCount,
            replyCount,
          });
        }
      }

      // 补充链接
      const links = [...document.querySelectorAll('a[href*="news,"]')];
      items.forEach((item, i) => {
        if (links[i]) {
          const href = links[i].href;
          const idMatch = href.match(/news,\d+,(\d+)/);
          if (idMatch) item.postId = idMatch[1];
        }
      });

      return items.filter(i => i.postId);
    });

    if (!posts.length) throw new EmptyResultError(`话题 ${id} 暂无帖子`);
    return posts;
  }
});
