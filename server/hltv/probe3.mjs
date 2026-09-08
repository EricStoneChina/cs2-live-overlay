// 探针 3:dump 地图区与记分板的 DOM 结构,确定稳定解析选择器
import { chromium } from "playwright";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const browser = await chromium.launch({
  headless: true,
  args: ["--disable-blink-features=AutomationControlled"],
});
const ctx = await browser.newContext({ userAgent: UA, locale: "en-US" });
const page = await ctx.newPage();

await page.goto(
  "https://www.hltv.org/matches/2397600/parivision-vs-tyloo-fissure-playground-3",
  { waitUntil: "domcontentloaded", timeout: 45000 }
);
await page.waitForTimeout(8000);

// 1. 地图列表区的 HTML 结构
const mapHtml = await page.evaluate(() => {
  const candidates = document.querySelectorAll(
    ".mapholder, .map-holder, .match-map, .map, [class*='mapholder'], [class*='match-map']"
  );
  const out = [];
  for (const el of candidates) {
    const t = el.innerText.replace(/\s+/g, " ").trim().slice(0, 120);
    if (t) out.push({ tag: el.tagName, cls: el.className, text: t, html: el.outerHTML.slice(0, 400) });
  }
  return out.slice(0, 6);
});
console.log("=== 地图候选元素 ===");
for (const m of mapHtml) {
  console.log(`[${m.tag}.${m.cls}] "${m.text}"\n  ${m.html.replace(/\s+/g, " ").slice(0, 300)}\n`);
}

// 2. 实时记分板区域
const scoreHtml = await page.evaluate(() => {
  const el = document.querySelector(".live-scoreboard, .match-info-box, [class*='scoreboard']");
  return el ? el.outerHTML.slice(0, 800) : "(未找到 scoreboard 容器)";
});
console.log("=== 记分板容器 ===");
console.log(scoreHtml);

// 3. 直播状态标识(确认这是 live 页面)
const liveBadge = await page.evaluate(() => {
  const b = document.querySelector(".match-info-box .time, .matchInfo .time, [class*='live']");
  return b ? b.innerText.trim() : "(无)";
});
console.log("=== live 标识 ===", liveBadge);

await browser.close();
