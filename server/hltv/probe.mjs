// HLTV 抓取可行性探针:测 Playwright 能否绕过 Cloudflare 并拿到实时比赛
import { chromium } from "playwright";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const browser = await chromium.launch({
  headless: true,
  args: ["--disable-blink-features=AutomationControlled"],
});
const ctx = await browser.newContext({ userAgent: UA, locale: "en-US" });
const page = await ctx.newPage();

await page.goto("https://www.hltv.org/matches", {
  waitUntil: "domcontentloaded",
  timeout: 45000,
});
// 给 Cloudflare 质询留时间
await page.waitForTimeout(12000);

console.log("final URL:", page.url());
console.log("title:", await page.title());

const body = await page.content();
console.log("body len:", body.length);
console.log("has CF challenge:", /Just a moment|cf-chl|captcha/i.test(body));

// 提取所有比赛链接
const links = await page.evaluate(() => {
  const seen = new Set();
  const out = [];
  for (const a of document.querySelectorAll("a[href*='/matches/']")) {
    const h = a.getAttribute("href");
    if (h && /\/matches\/\d+\//.test(h) && !h.includes("/stats") && !seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out.slice(0, 20);
});
console.log("match links:", links.length ? links.join("\n  ") : "(无)");

await browser.close();
