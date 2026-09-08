// 探针 4:/matches 列表页的 live 比赛区块结构
import { chromium } from "playwright";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const browser = await chromium.launch({
  headless: true,
  args: ["--disable-blink-features=AutomationControlled"],
});
const ctx = await browser.newContext({ userAgent: UA, locale: "en-US" });
const page = await ctx.newPage();

await page.goto("https://www.hltv.org/matches", { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(10000);

const info = await page.evaluate(() => {
  // 找 live 比赛容器:常见 class 猜测
  const sels = [
    ".live-match",
    ".liveMatch",
    ".live-match-container",
    "[class*='live-match']",
    "[class*='liveMatch']",
  ];
  const found = {};
  for (const s of sels) {
    const els = document.querySelectorAll(s);
    found[s] = els.length;
  }
  // 抓第一个候选的 HTML 结构
  const sample = document.querySelector(".live-match, .liveMatch, [class*='live-match']");
  return { found, sampleHtml: sample ? sample.outerHTML.slice(0, 900) : "(无)" };
});
console.log("选择器命中数:", JSON.stringify(info.found, null, 0));
console.log("=== 示例 live 元素 ===");
console.log(info.sampleHtml);

// 提取 live 比赛的链接与队伍名
const liveMatches = await page.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll("[class*='live-match'] a, [class*='live-match'] a[href*='/matches/']")) {
    const h = el.getAttribute("href");
    const txt = el.innerText.replace(/\s+/g, " ").trim();
    if (h && /\/matches\/\d+\//.test(h) && txt) out.push({ href: h, text: txt.slice(0, 80) });
  }
  return out.slice(0, 8);
});
console.log("=== live 比赛条目 ===");
for (const m of liveMatches) console.log(`  ${m.text}\n    → ${m.href}`);

await browser.close();
