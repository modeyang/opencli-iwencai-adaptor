// ~/.opencli/clis/guba/homepage.js
// 东方财富股吧 — 首页热帖

import { cli, Strategy } from '@jackwener/opencli/registry';
import { EmptyResultError } from '@jackwener/opencli/errors';

cli({
  site: 'guba',
  name: 'homepage-hot',
  access: 'read',
  description: '股吧首页全站热帖排行',
  domain: 'guba.eastmoney.com',
  strategy: Strategy.COOKIE,
  browser: true,
  args: [],
  columns: ['postId','title','author','stockCode','stockName','readCount','replyCount','hotRank','publishTime'],
  func: async (page) => {
    await page.goto('https://guba.eastmoney.com/');
    await page.wait('time 3000');

    const hotPosts = await page.evaluate(() => {
      const items = [];
      const bodyText = document.body.innerText;
      const lines = bodyText.split('\n').map(l => l.trim());

      // 找 "热门个股吧" 区域的排行
      // 格式: N. 股票名吧 XX.XX%
      const regex = /(\d+)\.\s+(.+?)吧\s+([\d.]+)%/g;
      let match;
      while ((match = regex.exec(bodyText)) !== null) {
        items.push({
          rank: parseInt(match[1], 10),
          name: match[2].trim(),
          changePct: parseFloat(match[3]),
        });
      }

      return items;
    });

    if (!hotPosts.length) throw new EmptyResultError('首页暂无热帖');

    // 作为热吧排行返回（首页主要是股票吧排行而非帖子排行）
    return hotPosts.map((item, i) => ({
      postId: '',
      title: `${item.name}吧`,
      author: '',
      stockCode: '',
      stockName: item.name,
      readCount: 0,
      replyCount: 0,
      hotRank: item.rank || i + 1,
      publishTime: 0,
    }));
  }
});
