// HLTV 实时小分抓取器
// 用 Playwright 真实浏览器绕过 Cloudflare,抓取进行中比赛的回合比分。
// 每次抓取启动浏览器 → 抓取 → 关闭,避免常驻浏览器占用内存(用户内存敏感)。
//
// 运行环境变量: PLAYWRIGHT_BROWSERS_PATH=/d/Downloads/ms-playwright

import { chromium } from "playwright";

// 基础 UA 前缀;每次新建 context 用 pickUA() 随机 Chrome 小版本,降低静态 UA 指纹被聚合识别
const UA_PREFIX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)";
const BASE = "https://www.hltv.org";
const CF_WAIT = 10000;

function pickUA() {
  const major = 124 + Math.floor(Math.random() * 4); // 124–127
  const build = `${major}.0.${Math.floor(Math.random() * 3000)}.${Math.floor(Math.random() * 200)}`;
  return `${UA_PREFIX} Chrome/${build} Safari/537.36`;
}

/** 启动浏览器;调用方负责 close */
async function launch() {
  return chromium.launch({
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"],
  });
}

/** 为一次抓取新建独立 context+page(独立 UA/缓存),显式关闭以尽早回收资源 */
async function newPage(browser) {
  const ctx = await browser.newContext({ userAgent: pickUA(), locale: "en-US" });
  return { ctx, page: await ctx.newPage() };
}

/**
 * 抓 /matches 列表页,返回所有 live 比赛(含 href 与队伍名)。
 * 注:列表页的回合比分为 WebSocket 异步推送,时序不稳,统一从详情页拿。
 */
export async function scrapeHltvList() {
  const browser = await launch();
  try {
    const { ctx, page } = await newPage(browser);
    try {
      await page.goto(`${BASE}/matches`, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(CF_WAIT);
      return await page.evaluate(() => {
      const out = [];
      for (const wrap of document.querySelectorAll(".live-match-container")) {
        const a = wrap.querySelector("a[href*='/matches/']");
        if (!a) continue;
        const href = a.getAttribute("href");
        if (!/\/matches\/\d+\//.test(href)) continue;
        const nameEls = [...wrap.querySelectorAll(".match-team-name, .match-team, [class*='team-name']")]
          .map((e) => e.innerText.trim())
          .filter((t) => t && !/^[()\d\s-]+$/.test(t)) // 过滤比分元素
          .slice(0, 2);
        out.push({ id: wrap.getAttribute("data-match-id"), href, names: nameEls });
      }
      return out;
    });
    } finally {
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
}

/**
 * 抓指定比赛的详情页(地图列表、当前地图回合比分、实时回合)。
 * @param {Array<string>} hrefs 形如 ["/matches/2397600/parivision-vs-tyloo-..."]
 */
export async function scrapeHltvMatches(hrefs) {
  const browser = await launch();
  const results = [];
  try {
    for (const href of hrefs) {
      // 每场新建独立 context+page:避免复用同一页面状态触发 Cloudflare 关联封禁
      const { ctx, page } = await newPage(browser);
      try {
        await page.goto(BASE + href, { waitUntil: "domcontentloaded", timeout: 45000 });
        // 显式等比分/地图元素出现(等待 Cloudflare 二次质询与异步渲染)
        try {
          await page.waitForSelector(".mapholder, .scoreboard", { timeout: 20000 });
        } catch {
          /* 页面可能已结束或非 live,继续尝试读 DOM */
        }
        await page.waitForTimeout(3000);

        const detail = await page.evaluate(() => {
          const maps = [...document.querySelectorAll(".mapholder")].map((el) => {
            const leftEl = el.querySelector(".results-left");
            const rightEl = el.querySelector(".results-right");
            return {
              name: el.querySelector(".mapname")?.innerText ?? null,
              left: leftEl ? leftEl.innerText.replace(/\s+/g, " ").trim() : null,
              right: rightEl ? rightEl.innerText.replace(/\s+/g, " ").trim() : null,
            };
          });
          const roundEl = document.querySelector(".currentRoundText");
          return {
            maps,
            round: roundEl ? roundEl.innerText.replace(/\s+/g, " ").trim() : null,
            ct: document.querySelector(".ctScore")?.innerText ?? null,
            ts: document.querySelector(".tScore")?.innerText ?? null,
            live: !!document.querySelector(".scoreboard"),
          };
        });
        const title = await page.title();
        const teamMatch = title.match(/^(.+?)\s+vs\.?\s+(.+?)\s+at\s+/i);
        results.push({
          href,
          teams: teamMatch ? [teamMatch[1].trim(), teamMatch[2].trim()] : [],
          detail,
        });
      } catch (e) {
        results.push({ href, detail: null, error: String(e.message) });
      } finally {
        await ctx.close();
      }
    }
    return results;
  } finally {
    await browser.close();
  }
}

/** 队伍名归一化,用于跨源匹配 */
export function normalizeName(n) {
  return String(n || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
