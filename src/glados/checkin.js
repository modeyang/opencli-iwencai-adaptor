import { cli, Strategy } from '@jackwener/opencli/registry';

cli({
  site: 'glados',
  name: 'checkin',
  description: '执行 GLaDOS 每日签到，返回积分变化与状态',
  access: 'write',
  example: 'opencli glados checkin -f yaml',
  domain: 'glados.cloud',
  strategy: Strategy.COOKIE,
  browser: true,
  args: [],
  columns: ['status', 'points_before', 'points_after', 'gained', 'message'],
  func: async (page, kwargs) => {
    const CHECKIN_URL = 'https://glados.cloud/console/checkin';

    // 1. 打开签到页
    await page.goto(CHECKIN_URL, { waitUntil: 'networkidle', timeout: 30000 });
    await page.wait(1500);

    // 2. 读取签到前积分 + 尝试点击签到按钮（在页面上下文中一次性完成）
    const result = await page.evaluate(() => {
      // 查找积分元素
      const pointsEl = Array.from(document.querySelectorAll('div'))
        .find(el => el.textContent?.trim() === 'Points')?.parentElement?.querySelector('div:last-child');
      const pointsBefore = pointsEl ? parseInt(pointsEl.textContent?.trim() || '0') : 0;

      // 查找签到按钮
      const buttons = Array.from(document.querySelectorAll('button'));
      const checkinBtn = buttons.find(btn => 
        btn.textContent?.includes('签到') || 
        btn.textContent?.includes('Check in') || 
        btn.textContent?.includes('Check-in')
      );

      let clicked = false;
      let message = '';
      let alreadyCheckedIn = false;

      if (checkinBtn && !checkinBtn.disabled) {
        checkinBtn.click();
        clicked = true;
      } else {
        // 检查是否已签到
        const statusEl = Array.from(document.querySelectorAll('*')).find(el => 
          el.textContent?.includes('Checkin! Got') ||
          el.textContent?.includes('已签到') ||
          el.textContent?.includes('Checked in')
        );
        if (statusEl) {
          message = statusEl.textContent?.trim() || '';
          alreadyCheckedIn = true;
          clicked = true; // 视为已完成
        }
      }

      return { pointsBefore, clicked, alreadyCheckedIn, message };
    });

    // 3. 等待结果
    if (result.clicked) {
      await page.wait(2000);
    }

    // 4. 读取签到后积分和消息
    const afterResult = await page.evaluate(() => {
      const pointsEl = Array.from(document.querySelectorAll('div'))
        .find(el => el.textContent?.trim() === 'Points')?.parentElement?.querySelector('div:last-child');
      const pointsAfter = pointsEl ? parseInt(pointsEl.textContent?.trim() || '0') : 0;

      // 精确定位：包含 "Checkin! Got" 的 span
      const statusEl = Array.from(document.querySelectorAll('span')).find(el => {
        const t = el.textContent?.trim() || '';
        return t.includes('Checkin! Got') || t.includes('已签到') || t.includes('Checked in');
      });
      const message = statusEl ? statusEl.textContent?.trim() : '';

      return { pointsAfter, message };
    });

    const pointsBefore = result.pointsBefore;
    const pointsAfter = afterResult.pointsAfter;
    const gained = pointsAfter - pointsBefore;
    const status = result.clicked 
      ? (gained > 0 ? 'success' : (result.alreadyCheckedIn ? 'already_checked_in' : 'no_change'))
      : 'failed';

    return [{
      status,
      points_before: pointsBefore,
      points_after: pointsAfter,
      gained,
      message: afterResult.message || 
        (status === 'success' ? `签到成功，获得 ${gained} 积分` : 
         status === 'already_checked_in' ? '今日已签到' : 
         status === 'no_change' ? '签到完成但积分未变' : '签到失败，未找到按钮')
    }];
  },
});
