// 在页面里执行一段 JS 并打印结果，排查用：
//   node tools/probe.mjs '<返回值的 JS 表达式>' [地址]
// 需要先启动本地服务：python3 -m http.server 8767
import puppeteer from 'puppeteer-core';

const expr = process.argv[2];
const url = process.argv[3] || 'http://127.0.0.1:8767/';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1600,900'],
  defaultViewport: { width: 1600, height: 900, deviceScaleFactor: Number(process.env.SHOT_DPR) || 1 },
});
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.type(), m.text()));
let pageError = null;
page.on('pageerror', (e) => {
  pageError = e;
  console.log('[pageerror]', e.message);
});
await page.goto(url, { waitUntil: 'load' });
// 页面脚本出错时立刻退出，不必等超时
for (let i = 0; i < 720 && !pageError; i++) {
  if (await page.evaluate(() => window.__ready === true || !!window.__error)) break;
  await new Promise((r) => setTimeout(r, 250));
}
if (pageError) {
  await browser.close();
  process.exit(1);
}
const result = await page.evaluate(`(async () => { ${expr} })()`);
console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 1));
await browser.close();
