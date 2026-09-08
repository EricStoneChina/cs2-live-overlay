// cs2-live-overlay 数据服务(零依赖,Node 18+ 内置 fetch)
//
// 职责:
//   1. 每 30s 轮询 PandaScore:进行中比赛 + 近期赛程
//   2. 按 tier S/A 过滤出 T1 赛事,规范化为 UI 友好结构
//   3. 本地 HTTP 提供 JSON,悬浮窗 UI 轮询拉取
//
// 端点:
//   GET /api/overview  → { updatedAt, running: [], upcoming: [] }
//   GET /api/health    → { ok, updatedAt, error? }
//
// 运行: node server.mjs  (或 bun server.mjs)
// 注意: 免费层拿不到地图内回合比分(如 13:7),只能提供"第几图 + 状态 + 系列比分"

import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "./config.mjs";

// 静态 UI 目录(悬浮窗前端),由同一进程一并提供,省一个常驻进程
const UI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../app/ui");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const PANDASCORE = "https://api.pandascore.co";
const USER_AGENT = "cs2-live-overlay/0.1";
const TIER_SET = new Set(config.tiers);

// ---------------- 数据获取 ----------------

async function pandascore(path, params = {}) {
  const qs = new URLSearchParams({ token: config.token, per_page: 100, ...params });
  const resp = await fetch(`${PANDASCORE}${path}?${qs}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    throw new Error(`PandaScore ${path} → HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  }
  return resp.json();
}

// 把 PandaScore match 对象规范化为 UI 友好结构
function normalizeMatch(m) {
  const opps = m.opponents || [];
  const teams = opps.map((o) => ({
    id: o.opponent?.id ?? null,
    name: o.opponent?.name ?? "?",
    logo: o.opponent?.image_url ?? null,
  }));
  const results = m.results || [];
  const seriesScore = [results[0]?.score ?? null, results[1]?.score ?? null];
  const maps = (m.games || []).map((g) => ({
    position: g.position,
    status: g.status, // not_started | running | finished
    winnerId: g.winner?.id ?? null,
  }));
  const streams = (m.streams_list || [])
    .filter((s) => s.main)
    .map((s) => ({ url: s.raw_url, lang: s.language }));
  return {
    id: m.id,
    name: m.name ?? null,
    league: m.league?.name ?? "?",
    tournament: m.tournament?.name ?? "?",
    tier: m.tournament?.tier ?? null,
    teams,
    seriesScore,
    format: m.number_of_games ? `Bo${m.number_of_games}` : null,
    maps,
    liveSupported: m.live?.supported ?? false,
    streams,
    beginAt: m.begin_at ?? null,
    status: m.status,
  };
}

function isT1(m) {
  return TIER_SET.has(m.tournament?.tier);
}

// ---------------- 缓存与轮询 ----------------

const state = {
  running: [],
  upcoming: [],
  updatedAt: null,
  lastError: null,
};

async function poll() {
  try {
    const [running, upcoming] = await Promise.all([
      pandascore("/csgo/matches/running"),
      pandascore("/csgo/matches/upcoming"),
    ]);

    // 近期 T1 赛程:只保留未来 config.upcomingDays 天内
    const cutoff = new Date(Date.now() + config.upcomingDays * 24 * 3600 * 1000).getTime();
    const upcomingT1 = upcoming
      .filter(isT1)
      .filter((m) => {
        const t = m.begin_at ? new Date(m.begin_at).getTime() : 0;
        return t >= Date.now() - 60_000 && t <= cutoff;
      })
      .sort((a, b) => (a.begin_at || "").localeCompare(b.begin_at || ""))
      .slice(0, 20)
      .map(normalizeMatch);

    state.running = running.filter(isT1).map(normalizeMatch);
    state.upcoming = upcomingT1;
    state.updatedAt = new Date().toISOString();
    state.lastError = null;
    console.log(
      `[poll] ${new Date().toLocaleTimeString()} running=${state.running.length} upcoming=${state.upcoming.length}`
    );
  } catch (err) {
    state.lastError = String(err.message || err);
    console.error(`[poll] ${state.lastError}`);
  }
}

// ---------------- HTTP 服务 ----------------

function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

// 服务前端静态文件;找不到返回 false
function serveStatic(res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === "/") p = "/index.html";
  const file = path.join(UI_ROOT, p);
  if (!file.startsWith(UI_ROOT) || !existsSync(file)) return false;
  res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" });
  res.end(readFileSync(file));
  return true;
}

const server = http.createServer((req, res) => {
  // 简单 CORS,方便浏览器预览调试
  res.setHeader("Access-Control-Allow-Origin", "*");
  const url = new URL(req.url, `http://localhost:${config.port}`);
  if (url.pathname.startsWith("/api")) {
    console.log(`[req] ${new Date().toLocaleTimeString()} ${url.pathname}`);
  }

  // 静态 UI(先于 API 判断,api 前缀独立)
  if (!url.pathname.startsWith("/api")) {
    if (serveStatic(res, url)) return;
    json(res, 404, { error: "not found" });
    return;
  }

  if (url.pathname === "/api/overview") {
    json(res, 200, {
      updatedAt: state.updatedAt,
      running: state.running,
      upcoming: state.upcoming,
      lastError: state.lastError,
    });
  } else if (url.pathname === "/api/health") {
    json(res, 200, { ok: !!state.updatedAt, updatedAt: state.updatedAt, error: state.lastError });
  } else {
    json(res, 404, { error: "not found" });
  }
});

server.listen(config.port, () => {
  console.log(`CS2 数据服务已启动: http://localhost:${config.port}`);
  console.log(`  /api/overview  悬浮窗数据  /api/health  健康检查`);
  console.log(`  轮询间隔 ${config.pollIntervalMs / 1000}s, T1 过滤 tier=${config.tiers.join("/")}`);
});

poll();
setInterval(poll, config.pollIntervalMs);
