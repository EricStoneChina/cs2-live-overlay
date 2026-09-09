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
// 运行: node server.mjs  (需 config.mjs,参考 config.example.mjs)
// 小分(回合比分 13:7)由 HLTV 抓取增强提供,见 ./hltv/scraper.mjs

import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrapeHltvList, scrapeHltvMatches, normalizeName } from "./hltv/scraper.mjs";

// 配置:config.mjs 由用户从 config.example.mjs 复制而来(含个人 token,不入库)。
// 缺失或加载失败时给出友好提示,而非直接崩溃。
let config;
try {
  config = (await import("./config.mjs")).default;
} catch (err) {
  if (err?.code === "ERR_MODULE_NOT_FOUND") {
    console.error("❌ 未找到 server/config.mjs。");
    console.error("   请执行: cp server/config.example.mjs server/config.mjs");
    console.error("   然后编辑 server/config.mjs 填入你的 PandaScore token 后重新运行。");
  } else {
    console.error("❌ server/config.mjs 加载失败:", err?.message || err);
  }
  process.exit(1);
}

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
    acronym: o.opponent?.acronym ?? null,
    logo: o.opponent?.image_url ?? null,
  }));
  // 系列比分按 team_id 对齐到 opponents 顺序(不依赖 results 数组顺序,避免左右显示反)
  const scoreById = new Map((m.results || []).map((r) => [r.team_id, r.score]));
  const seriesScore = opps.map((o) => (scoreById.has(o.opponent?.id) ? scoreById.get(o.opponent.id) : null));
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
  // HLTV 小分增强:详情按 href 索引,供 running 比赛合并
  hltv: { details: {}, updatedAt: null, error: null },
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

// ---------------- HLTV 小分增强 ----------------

// 队伍名匹配:pandascore 队伍 vs hltv 队伍(归一化后精确或包含)
function teamPairMatch(pTeams, hTeams) {
  if (pTeams.length < 2 || hTeams.length < 2) return false;
  const eq = (a, b) => a === b;
  const sub = (a, b) => a && b && a.length >= 5 && b.length >= 5 && (a.includes(b) || b.includes(a));
  const ok = (x, y) => eq(x, y) || sub(x, y);
  return (
    (ok(pTeams[0], hTeams[0]) && ok(pTeams[1], hTeams[1])) ||
    (ok(pTeams[0], hTeams[1]) && ok(pTeams[1], hTeams[0]))
  );
}

// 解析 "17 - Inferno" → { round: 17, map: "Inferno" }
function parseRound(roundText) {
  if (!roundText) return null;
  const m = roundText.match(/(\d+)\s*-\s*(.+)$/);
  return m ? { round: Number(m[1]), map: m[2].trim() } : null;
}

// 判断一张图是否"仍在进行":双方比分都未达 MR12 决胜线(<13)即未结束。
// scoreboard 无回合数据时,用它从 mapholder 里挑出进行中的图。
function findLiveMap(maps) {
  for (const x of maps || []) {
    const ln = x?.left?.match(/(\d+)/)?.[1];
    const rn = x?.right?.match(/(\d+)/)?.[1];
    if (ln != null && rn != null && Number(ln) < 13 && Number(rn) < 13) {
      return { name: x.name, score: [Number(ln), Number(rn)] };
    }
  }
  return null;
}

let hltvBusy = false;
async function hltvPoll() {
  if (hltvBusy) return;
  // 没有进行中的 T1 比赛就不抓,零开销
  if (!state.running.length) {
    state.hltv = { details: {}, updatedAt: null, error: null };
    return;
  }
  hltvBusy = true;
  try {
    const list = await scrapeHltvList();
    const wanted = [];
    for (const m of state.running) {
      const pTeams = m.teams.map((t) => normalizeName(t.name));
      const hit = list.find((l) => teamPairMatch(pTeams, (l.names || []).map(normalizeName)));
      if (hit) wanted.push(hit);
    }
    const hrefs = [...new Set(wanted.map((w) => w.href))];
    let details = [];
    if (hrefs.length) details = await scrapeHltvMatches(hrefs);
    const byHref = {};
    for (const d of details) {
      if (!d.detail) continue;
      // title 解析队伍失败时,回退到列表页的队伍名(更稳定)
      if (!d.teams || !d.teams.length) {
        const hit = wanted.find((w) => w.href === d.href);
        if (hit && hit.names && hit.names.length) d.teams = hit.names.slice(0, 2);
      }
      byHref[d.href] = d;
    }
    state.hltv = { details: byHref, updatedAt: new Date().toISOString(), error: null };
    console.log(`[hltv] live=${list.length} 匹配=${hrefs.length} 有比分=${details.filter((d) => d.detail).length}`);
  } catch (e) {
    state.hltv.error = String(e.message || e);
    console.error(`[hltv] ${state.hltv.error}`);
  } finally {
    hltvBusy = false;
  }
}

// 把 HLTV 小分合并进某场 running 比赛(未匹配则原样返回)
function attachHltv(m) {
  const pTeams = m.teams.map((t) => normalizeName(t.name));
  for (const d of Object.values(state.hltv.details)) {
    const hTeams = (d.teams || []).map(normalizeName);
    if (!teamPairMatch(pTeams, hTeams)) continue;
    const dt = d.detail;
    // 进行中的地图以 scoreboard 回合为准(round 含回合数+地图名)。
    // round 为 null/无数字 → 处于场间或已结束,不标记进行中图,避免误闪烁上一图比分。
    const rp = parseRound(dt?.round);
    let currentMap = rp?.map ?? null;
    let score = null;
    if (currentMap) {
      const cm = (dt?.maps || []).find((x) => x.name === currentMap);
      const ln = cm?.left?.match(/(\d+)/)?.[1];
      const rn = cm?.right?.match(/(\d+)/)?.[1];
      if (ln != null && rn != null) {
        score = [Number(ln), Number(rn)];
      } else if (dt?.ct != null && dt?.ct !== "") {
        // mapholder 无比分但 scoreboard 有实时回合 → 用 scoreboard(CT:T)
        score = [Number(dt.ct), Number(dt.ts)];
      }
    } else {
      // scoreboard 无回合数据 → 从 mapholder 推断进行中的图(比分未达决胜线)
      const live = findLiveMap(dt?.maps);
      if (live) {
        currentMap = live.name;
        score = live.score;
      } else if (dt?.ct != null && dt?.ct !== "") {
        score = [Number(dt.ct), Number(dt.ts)];
      }
    }
    return {
      ...m,
      hltv: {
        currentMap,
        round: rp?.round ?? null,
        score,
        maps: (dt?.maps || []).map((x) => ({ name: x.name, left: x.left, right: x.right })),
        updatedAt: state.hltv.updatedAt,
      },
    };
  }
  return m;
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
  // 用 UI_ROOT + path.sep 判断,避免同名兄弟目录(如 /app/ui-secrets)被误判为 UI 子路径
  if (!file.startsWith(UI_ROOT + path.sep) || !existsSync(file)) return false;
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
      running: state.running.map(attachHltv),
      upcoming: state.upcoming,
      hltvUpdatedAt: state.hltv.updatedAt,
      hltvError: state.hltv.error,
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

hltvPoll();
setInterval(hltvPoll, config.hltvIntervalMs || 60_000);
