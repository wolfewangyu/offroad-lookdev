// 用无头 Chrome 打开页面并截图，供调参时对照参考视频。
//
//   node tools/shot.mjs [地址] [机位,机位…] [输出前缀] ['{"dirt":0}']
//
// 机位：ref / side / wheel / rear / top（见 src/main.js 的 VIEWS）
// 需要先启动本地服务：python3 -m http.server 8767
// 依赖 puppeteer-core（仅开发用）：cd tools && npm i
import puppeteer from 'puppeteer-core';

const url = process.argv[2] || 'http://127.0.0.1:8767/';
const views = (process.argv[3] || 'ref').split(',').filter(Boolean);
const out = process.argv[4] || 'renders/shot';
const patch = process.argv[5] ? JSON.parse(process.argv[5]) : null;
const size = (process.env.SHOT_SIZE || '1600x900').split('x').map(Number);

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars', `--window-size=${size[0]},${size[1]}`],
  defaultViewport: { width: size[0], height: size[1], deviceScaleFactor: Number(process.env.SHOT_DPR) || 1 },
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
const error = await page.evaluate(() => window.__error || null);
if (error) {
  console.error('页面报错：', error);
  await browser.close();
  process.exit(1);
}
await page.evaluate(() => {
  if (window.gui) window.gui.hide();
  document.getElementById('hud').style.display = 'none';
});
if (patch) await page.evaluate((p) => window.__applyLook(p), patch);
if (process.env.SHOT_DEBUG) console.log('太阳信息', await page.evaluate(() => JSON.stringify(window.__sunInfo())));
for (const v of views) {
  await page.evaluate((name) => (name === 'sun' ? window.__lookAtSun() : window.__setView(name)), v);
  await new Promise((r) => setTimeout(r, 600));
  const path = `${out}_${v}.png`;
  await page.screenshot({ path });
  console.log('已保存', path);
}
await browser.close();
