import { cli, Strategy } from '@jackwener/opencli/registry';
import {
  ArgumentError,
  CommandExecutionError,
  EmptyResultError,
  TimeoutError,
} from '@jackwener/opencli/errors';

const DOMAIN = 'mastersgo.cc';

function positiveInt(value, defaultValue, label, { min = 1, max = null } = {}) {
  const raw = value ?? defaultValue;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new ArgumentError(`${label} must be a positive integer`);
  if (n < min) throw new ArgumentError(`${label} must be >= ${min}`);
  if (max !== null && n > max) throw new ArgumentError(`${label} must be <= ${max}`);
  return n;
}

function wantedType(value) {
  const type = String(value ?? 'report').trim().toLowerCase();
  if (!['report', 'image'].includes(type)) throw new ArgumentError('type must be report or image');
  return type;
}

async function clickExport(page, type) {
  const result = await page.evaluate(`(() => {
    const type = ${JSON.stringify(type)};
    const report = document.querySelector('.printable-area');
    if (!report) return { ok: false, code: 'NO_REPORT' };

    const labelPatterns = type === 'report'
      ? [/导出报告/, /Export Report/i]
      : [/导出图片/, /Export Image/i];
    const buttons = Array.from(document.querySelectorAll('button'));
    const button = buttons.find((btn) => {
      const label = [btn.getAttribute('aria-label'), btn.textContent].filter(Boolean).join(' ');
      return labelPatterns.some((re) => re.test(label));
    });
    if (!button) return { ok: false, code: 'NO_BUTTON' };
    if (button.disabled) return { ok: false, code: 'DISABLED', text: button.textContent || button.getAttribute('aria-label') || '' };
    button.click();
    return { ok: true };
  })()`);

  if (result?.ok) return;
  if (result?.code === 'NO_REPORT') throw new EmptyResultError('mastersgo export', 'no current analysis report is rendered');
  if (result?.code === 'NO_BUTTON') throw new CommandExecutionError(`mastersgo ${type} export button not found`);
  if (result?.code === 'DISABLED') throw new CommandExecutionError(`mastersgo ${type} export button is disabled: ${result.text || ''}`);
  throw new CommandExecutionError(`mastersgo ${type} export click failed`);
}

async function readStatus(page) {
  return page.evaluate(`(() => {
    const status = Array.from(document.querySelectorAll('[role="status"], [role="alert"]'))
      .map((el) => (el.textContent || '').trim())
      .filter(Boolean)
      .join('\\n');
    return status;
  })()`);
}

cli({
  site: 'mastersgo',
  name: 'export',
  access: 'read',
  description: '导出超级挖掘机当前分析报告为 HTML 或 PNG',
  example: 'opencli mastersgo export --type report -f yaml',
  domain: DOMAIN,
  strategy: Strategy.UI,
  browser: true,
  siteSession: 'persistent',
  args: [
    { name: 'type', type: 'string', default: 'report', help: '导出类型: report 或 image' },
    { name: 'timeout', type: 'int', default: 60, help: '等待下载完成的秒数 (5-180)' },
  ],
  columns: ['type', 'status', 'filename', 'downloadPath', 'message'],
  func: async (page, args) => {
    const type = wantedType(args.type);
    const timeoutSec = positiveInt(args.timeout, 60, 'timeout', { min: 5, max: 180 });
    const pattern = type === 'report' ? '.html' : '.png';

    await clickExport(page, type);

    let downloaded = null;
    try {
      downloaded = await page.waitForDownload(pattern, timeoutSec * 1000);
    } catch (error) {
      const status = await readStatus(page);
      if (/已导出|exported/i.test(status)) {
        return [{
          type,
          status: 'exported',
          filename: null,
          downloadPath: null,
          message: status,
        }];
      }
      throw new TimeoutError(`mastersgo export ${type}`, timeoutSec);
    }

    if (!downloaded?.downloaded) {
      const status = await readStatus(page);
      if (/已导出|exported/i.test(status)) {
        return [{
          type,
          status: 'exported',
          filename: null,
          downloadPath: null,
          message: status,
        }];
      }
      throw new TimeoutError(`mastersgo export ${type}`, timeoutSec);
    }

    const filename = downloaded?.filename || downloaded?.suggestedFilename || downloaded?.name || null;
    const downloadPath = downloaded?.path || downloaded?.filePath || downloaded?.filename || null;
    return [{
      type,
      status: 'downloaded',
      filename,
      downloadPath,
      message: await readStatus(page),
    }];
  },
});
