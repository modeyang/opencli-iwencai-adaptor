import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, CommandExecutionError } from '@jackwener/opencli/errors';

cli({
  site: 'iwencai',
  name: 'screener',
  access: 'read',
  description: '使用问财AI选股，输入条件获取筛选结果',
  domain: 'www.iwencai.com',
  strategy: Strategy.UI,
  browser: true,
  args: [
    { name: 'q', type: 'string', required: true, positional: true, help: '选股条件（如：市盈率小于20的科技股）' },
    { name: 'timeout', type: 'int', default: 60, help: '等待结果超时秒数' },
  ],
  columns: ['query', 'count', 'headers', 'results'],
  func: async (page, kwargs) => {
    const query = String(kwargs.q || '').trim();
    if (!query) throw new CliError('INVALID_ARGUMENT', '请提供选股条件', 'opencli iwencai screener "市盈率小于20且营收增长率大于30%"');

    const timeoutSec = Math.max(20, Number(kwargs.timeout) || 60);

    await page.goto('https://www.iwencai.com/screener', { settleMs: 2000 });

    try {
      await page.wait({ selector: 'textarea', timeout: 10 });
    } catch {
      throw new CommandExecutionError('问财选股页面加载超时，请确认已登录');
    }

    // 输入查询文本
    await page.evaluate(`(() => {
      const text = ${JSON.stringify(query)};
      const input = document.querySelector('textarea') ||
                    document.querySelector('input[type="text"]') ||
                    document.querySelector('[contenteditable="true"]');
      if (!input) return;
      input.focus();
      if (input.getAttribute('contenteditable') === 'true') {
        input.innerHTML = '';
        const p = document.createElement('p');
        p.textContent = text;
        input.appendChild(p);
      } else {
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
                          || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (nativeSetter) nativeSetter.call(input, text);
        else input.value = text;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    await page.wait(1);

    // 查找并点击搜索按钮 + fallback Enter
    await page.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
      let clicked = false;
      for (const btn of btns) {
        const text = (btn.textContent || '').trim();
        const cls = (btn.className && typeof btn.className === 'string') ? btn.className : '';
        if (/(搜索|查询|send|search|确认|确定)/i.test(text + cls)) {
          btn.click();
          clicked = true;
          break;
        }
      }
      if (!clicked) {
        const input = document.querySelector('textarea') || document.querySelector('input[type="text"]');
        if (input) {
          input.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
            bubbles: true, cancelable: true
          }));
        }
      }
    })()`);

    // 轮询等待结果表格出现
    const timeoutMs = timeoutSec * 1000;
    const startTime = Date.now();
    let hasData = false;

    while (Date.now() - startTime < timeoutMs) {
      const found = await page.evaluate(`(() => {
        const tables = document.querySelectorAll('table');
        for (const t of tables) {
          const txt = (t.textContent || '').trim();
          if (txt.length > 50 && !txt.includes('加载中') && !txt.includes('loading')) {
            return true;
          }
        }
        return false;
      })()`);

      if (found) { hasData = true; await page.wait(2); break; }
      await page.wait(2);
    }

    if (!hasData) {
      throw new CliError('EMPTY_RESULT', '未获取到选股结果，请检查输入条件或增加 --timeout');
    }

    // 等一下确保数据完全渲染
    await page.wait(2);

    // 第二步：提取结构化表头和数据
    const extracted = await page.evaluate(`(() => {
      const allTables = document.querySelectorAll('table');

      // 策略1: thead + tbody
      for (const table of allTables) {
        const thead = table.querySelector('thead');
        const tbody = table.querySelector('tbody');
        if (!thead || !tbody) continue;
        const ths = thead.querySelectorAll('th, td');
        if (ths.length === 0) continue;
        const headers = Array.from(ths).map(c => (c.textContent || '').trim()).filter(Boolean);
        const rows = [];
        for (const tr of tbody.querySelectorAll('tr')) {
          const row = Array.from(tr.querySelectorAll('td, th')).map(c => (c.textContent || '').trim());
          if (row.length >= 3 && row.some(c => c.length > 0)) rows.push(row);
        }
        if (headers.length && rows.length) return { headers, rows };
      }

      // 策略2: 有 th 元素的 table（th 是表头，跳过第一行）
      for (const table of allTables) {
        const ths = table.querySelectorAll('th');
        if (ths.length === 0) continue;
        const headers = Array.from(ths).map(c => (c.textContent || '').trim()).filter(Boolean);
        const trs = table.querySelectorAll('tr');
        const rows = [];
        for (let i = 1; i < trs.length; i++) {
          const row = Array.from(trs[i].querySelectorAll('td, th')).map(c => (c.textContent || '').trim());
          if (row.length >= 3) rows.push(row);
        }
        if (headers.length && rows.length) return { headers, rows };
      }

      // 策略3: Ant Design 表格组件
      const antHeaders = document.querySelectorAll('.ant-table-thead th, .ant-table-header th');
      if (antHeaders.length > 0) {
        const headers = Array.from(antHeaders).map(c => (c.textContent || '').trim()).filter(Boolean);
        const bodyRows = document.querySelectorAll('.ant-table-tbody tr, .ant-table-body tr');
        const rows = [];
        for (const tr of bodyRows) {
          if (tr.closest('.ant-table-thead, .ant-table-header')) continue;
          const row = Array.from(tr.querySelectorAll('td')).map(c => (c.textContent || '').trim());
          if (row.length >= 3) rows.push(row);
        }
        if (headers.length && rows.length) return { headers, rows };
      }

      // 策略4: role="columnheader" + role="row"
      const colHeaders = document.querySelectorAll('[role="columnheader"]');
      if (colHeaders.length > 2) {
        const headers = Array.from(colHeaders).map(c => (c.textContent || '').trim()).filter(Boolean);
        const gridRows = document.querySelectorAll('[role="row"]');
        const rows = [];
        for (const row of gridRows) {
          if (row.querySelector('[role="columnheader"]')) continue;
          const cells = row.querySelectorAll('[role="gridcell"], [role="cell"], td');
          const vals = Array.from(cells).map(c => (c.textContent || '').trim()).filter(Boolean);
          if (vals.length >= 3) rows.push(vals);
        }
        if (headers.length && rows.length) return { headers, rows };
      }

      // 策略5: 任何 3+ 行的表格，检查第一行是否含表头关键字
      for (const table of allTables) {
        const allTrs = table.querySelectorAll('tr');
        if (allTrs.length < 3) continue;
        const firstRow = Array.from(allTrs[0].querySelectorAll('td, th')).map(c => (c.textContent || '').trim());
        const hasKeyHeader = firstRow.some(c =>
          /^(股票)?代码$|^(股票)?名称$|^现价$|^涨跌幅?$|^市盈率|^市净率|^总市值|^所属行业|^行业|^净利润|^营收|^毛利率|^成交量|^成交额|^换手率|^量比|^最高|^最低|^开盘|^昨收/i.test(c));
        if (hasKeyHeader) {
          const headers = firstRow.filter(Boolean);
          const rows = [];
          for (let i = 1; i < allTrs.length; i++) {
            const row = Array.from(allTrs[i].querySelectorAll('td, th')).map(c => (c.textContent || '').trim());
            if (row.length >= 3) rows.push(row);
          }
          if (rows.length > 0) return { headers, rows };
        }
      }

      return { headers: [], rows: [] };
    })()`);

    let headers = extracted.headers || [];
    let rows = extracted.rows || [];

    // 如果结构化提取失败，逐 cell 提取
    if (!rows.length) {
      const cellData = await page.evaluate(`(() => {
        for (const table of document.querySelectorAll('table')) {
          const trs = table.querySelectorAll('tr');
          if (trs.length < 3) continue;
          const allRows = [];
          for (const tr of trs) {
            const cells = Array.from(tr.querySelectorAll('td, th')).map(c => (c.textContent || '').trim());
            if (cells.length >= 3) allRows.push(cells);
          }
          if (allRows.length >= 3) return allRows;
        }
        return [];
      })()`);

      if (!cellData.length) throw new CliError('EMPTY_RESULT', '未获取到选股结果');

      // 使用第一行作为候选表头（但需要验证是否含特征文字）
      const firstRow = cellData[0];
      const hasKeyHeader = firstRow.some(c =>
        /^(股票)?代码$|^(股票)?名称$|^现价$|^涨跌幅?$|^市盈率|^市净率|^总市值|^所属行业|^行业$|^净利润|^营收|^毛利率|^成交量|^成交额|^换手率|^量比|^最高|^最低|^开盘|^昨收/i.test(c));

      if (hasKeyHeader) {
        headers = firstRow;
        rows = cellData.slice(1);
      } else {
        // 无表头：使用 wencai 默认列名（可能因查询条件不同而变化）
        var defaultHeaders = ['序号','□','股票代码','股票名称','现价','涨跌幅','市盈率(静态)','市盈率(动态)','市盈率(TTM)','市净率','总市值','每股收益','营业总收入','归属净利润','扣非净利润','量比/换手率','所属行业','市盈率','毛利率'];
        headers = defaultHeaders.slice(0, firstRow.length);
        while (headers.length < firstRow.length) headers.push('列' + (headers.length + 1));
        rows = cellData;
      }
    }

    // 格式化输出
    const headerLine = headers.join(' | ');
    const divider = headers.map(() => '---').join(' | ');
    const dataLines = rows.slice(0, 50).map(row => {
      while (row.length < headers.length) row.push('-');
      return row.slice(0, headers.length).join(' | ');
    });

    const formatted = [headerLine, divider, ...dataLines].join('\n');

    return [{
      query,
      count: rows.length,
      headers: headers.join(', '),
      results: formatted.length > 20000 ? formatted.substring(0, 20000) + '\n...[内容过长已截断]' : formatted,
    }];
  },
});
