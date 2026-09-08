// 探针 2:抓一个 live 比赛页,看比分/地图/回合数据结构
import { chromium } from "playwright";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const browser = await chromium.launch({
  headless: true,
  args: ["--disable-blink-features=AutomationControlled"],
});
const ctx = await browser.newContext({ userAgent: UA, locale: "en-US" });
const page = await ctx.newPage();

// 用探针1得到的进行中 FISSURE 比赛
await page.goto(
  "https://www.hltv.org/matches/2397600/parivision-vs-tyloo-fissure-playground-3",
  { waitUntil: "domcontentloaded", timeout: 45000 }
);
await page.waitForTimeout(8000);

console.log("URL:", page.url());
console.log("title:", await page.title());

// 看页面正文(前面 3000 字符),理解比分结构
const text = await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, "\n").slice(0, 4000));
console.log("=== 页面文本(前 4000 字符)===\n" + text);

await browser.close();
