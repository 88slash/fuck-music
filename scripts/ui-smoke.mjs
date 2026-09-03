/**
 * UI 冒烟测试：用系统里的 Chrome 打开界面，走一遍主要页面，
 * 收集控制台报错、未处理异常、失败的请求，并各截一张图。
 *
 * 存在的意义：类型检查和构建通过，不代表界面真的渲染出来了。
 * 这个脚本验证的是「玻璃效果生效了、五个页面都有内容、搜索能出结果、
 * 主题能切换、没有控制台报错」这些只能在浏览器里看到的事。
 *
 * 用法：
 *   npm i -D puppeteer-core     # 不在依赖里，只有要跑这个脚本时才装
 *   npm run build && npm start  # 起服务
 *   node scripts/ui-smoke.mjs [url]
 *
 * 用 puppeteer-core 而不是 puppeteer：直接复用系统装好的 Chrome，
 * 不用再下一份 150MB 的 Chromium。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const URL = process.argv[2] ?? 'http://127.0.0.1:5178';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = join(process.cwd(), 'data', 'ui-smoke');

const problems = [];
const consoleLines = [];

async function main() {
  mkdirSync(OUT, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 2 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const page = await browser.newPage();

  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    consoleLines.push(`[${type}] ${text}`);
    if (type === 'error') problems.push(`控制台错误: ${text}`);
    // React 的 key / hooks 警告都会走 warning，值得看
    if (type === 'warning' && /React|hook|key|Warning/i.test(text)) {
      problems.push(`React 警告: ${text}`);
    }
  });

  page.on('pageerror', (err) => problems.push(`未捕获异常: ${err.message}`));

  page.on('requestfailed', (req) => {
    const url = req.url();
    // devtools 的探测请求不算
    if (url.includes('/.well-known/')) return;
    problems.push(`请求失败: ${url} — ${req.failure()?.errorText ?? '未知'}`);
  });

  page.on('response', (res) => {
    if (res.status() >= 500) problems.push(`服务端 ${res.status()}: ${res.url()}`);
  });

  console.log(`打开 ${URL}`);
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30_000 });

  // 等 React 挂载出内容
  await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0, {
    timeout: 15_000,
  });

  const shot = async (name) => {
    // 动效跑一会儿再截，避免拍到过渡中间态
    await new Promise((r) => setTimeout(r, 500));
    const path = join(OUT, `${name}.png`);
    await page.screenshot({ path });
    console.log(`  截图 ${name}.png`);
  };

  /* ---------------- 检查外壳 ---------------- */

  const shell = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="主导航"]');
    const aurora = document.querySelector('.aurora');
    const glassCount = document.querySelectorAll('.glass, .glass-strong').length;
    const root = document.querySelector('#root');
    // 确认玻璃效果真的生效了，而不只是类名挂上了
    const firstGlass = document.querySelector('.glass');
    const style = firstGlass ? getComputedStyle(firstGlass) : null;
    // 用 getPropertyValue 读，带前缀的那份用驼峰属性名读不一定拿得到
    const bf =
      style?.getPropertyValue('backdrop-filter') ||
      style?.getPropertyValue('-webkit-backdrop-filter') ||
      '';
    return {
      navButtons: nav ? nav.querySelectorAll('button').length : 0,
      hasAurora: Boolean(aurora),
      glassCount,
      backdropFilter: bf,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      rootChildren: root?.children.length ?? 0,
      text: document.body.innerText.slice(0, 200),
    };
  });

  console.log('\n外壳检查:');
  console.log(`  导航按钮 ${shell.navButtons} 个`);
  console.log(`  背景光斑 ${shell.hasAurora ? '有' : '没有'}`);
  console.log(`  玻璃元素 ${shell.glassCount} 个`);
  console.log(`  backdrop-filter: ${shell.backdropFilter || '(空)'}`);
  console.log(`  body 背景: ${shell.bodyBg}`);
  console.log(`  强调色: ${shell.accent}`);

  if (shell.navButtons < 5) problems.push(`导航按钮只有 ${shell.navButtons} 个，应该是 5 个`);
  if (!shell.hasAurora) problems.push('背景光斑没渲染');
  if (!shell.backdropFilter || shell.backdropFilter === 'none') {
    problems.push('玻璃元素的 backdrop-filter 没生效');
  }

  await shot('01-search');

  /* ---------------- 走一遍搜索 ---------------- */

  console.log('\n搜索流程:');
  await page.type('input[aria-label="搜索"]', '晴天');
  await page.keyboard.press('Enter');

  // 等结果列表出现
  const gotResults = await page
    .waitForFunction(
      () => document.querySelectorAll('[role="listitem"]').length > 0,
      { timeout: 25_000 },
    )
    .then(() => true)
    .catch(() => false);

  const resultCount = await page.evaluate(
    () => document.querySelectorAll('[role="listitem"]').length,
  );
  console.log(`  搜索结果 ${resultCount} 条 ${gotResults ? '✓' : '✗'}`);
  if (!gotResults) problems.push('搜索没有出结果');
  await shot('02-search-results');

  // 选中第一条，看选择工具栏出不出来
  if (resultCount > 0) {
    await page.click('[role="listitem"]');
    await new Promise((r) => setTimeout(r, 300));
    const selectedText = await page.evaluate(() => document.body.innerText);
    const hasSelection = /已选\s*1/.test(selectedText);
    console.log(`  单选交互 ${hasSelection ? '✓' : '✗'}`);
    if (!hasSelection) problems.push('点击曲目后没有出现「已选」提示');
    await shot('03-selection');
  }

  /* ---------------- 逐页切换 ---------------- */

  console.log('\n页面切换:');
  const tabs = ['导入', '歌单', '转换', '设置'];
  for (const [i, label] of tabs.entries()) {
    const clicked = await page.evaluate((text) => {
      const btns = [...document.querySelectorAll('nav[aria-label="主导航"] button')];
      const target = btns.find((b) => b.textContent?.includes(text));
      if (!target) return false;
      target.click();
      return true;
    }, label);

    if (!clicked) {
      problems.push(`找不到「${label}」标签`);
      continue;
    }
    await new Promise((r) => setTimeout(r, 700));

    const bodyText = await page.evaluate(() => document.body.innerText);
    const rendered = bodyText.length > 100;
    console.log(`  ${label} ${rendered ? '✓' : '✗'} （${bodyText.length} 字）`);
    if (!rendered) problems.push(`「${label}」页面内容为空`);
    await shot(`0${4 + i}-${label}`);
  }

  /* ---------------- 浅色主题 ---------------- */

  console.log('\n浅色主题:');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label')?.includes('切换到浅色'),
    );
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 500));
  const lightBg = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  console.log(`  data-theme=${lightBg.theme} 背景=${lightBg.bg}`);
  if (lightBg.theme !== 'light') problems.push('切换浅色主题没生效');
  await shot('08-light');

  /* ---------------- 收尾 ---------------- */

  writeFileSync(join(OUT, 'console.log'), consoleLines.join('\n'), 'utf8');
  await browser.close();

  console.log('\n══════ 结果 ══════');
  if (problems.length === 0) {
    console.log('没有发现问题');
  } else {
    console.log(`发现 ${problems.length} 个问题：`);
    for (const p of problems) console.log(`  ✗ ${p}`);
  }
  console.log(`\n截图和控制台日志在 ${OUT}\n`);
  process.exit(problems.length ? 1 : 0);
}

main().catch((err) => {
  console.error('冒烟测试自身出错：', err);
  process.exit(2);
});
