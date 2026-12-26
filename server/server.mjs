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
import config from "./config.mjs";
import { scrapeHltvList, scrapeHltvMatches, normalizeName } from "./hltv/scraper.mjs";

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
  const maps = (m.games || []).map((g, i) => ({
    position: g.position ?? i + 1,
    status: g.status, // not_started | running | finished
    winnerId: g.winner?.id ?? g.winner_id ?? null,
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
    winnerId: m.winner?.id ?? m.winner_id ?? null,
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

// 返回 Panda 左队在 HLTV 中的位置。空名、重复名或两种排列都可能时不合并。
function teamPairMatch(pTeams, hTeams) {
  const [a, b] = pTeams;
  const [x, y] = hTeams;
  if (!a || !b || !x || !y || a === b || x === y) return null;
  if (a === x && b === y) return 0;
  if (a === y && b === x) return 1;
  const ok = (u, v) => u === v || (u.length >= 5 && v.length >= 5 && (u.includes(v) || v.includes(u)));
  const direct = ok(a, x) && ok(b, y);
  const reverse = ok(a, y) && ok(b, x);
  return direct === reverse ? null : reverse ? 1 : 0;
}

// 解析 "17 - Inferno" → { round: 17, map: "Inferno" }
function parseRound(roundText) {
  if (!roundText) return null;
  const m = roundText.match(/(\d+)\s*-\s*(.+)$/);
  return m ? { round: Number(m[1]), map: m[2].trim() } : null;
}

// MR12 常规赛先到 13 分，12 平后每轮 MR3 加时的目标为 16、19、22…
function mapFinished([a, b]) {
  const low = Math.min(a, b);
  const target = low < 12 ? 13 : 16 + 3 * Math.floor((low - 12) / 3);
  return Math.max(a, b) === target;
}

function mapScore(map) {
  const nums = [map.left, map.right].map((v) => String(v ?? "").match(/\b\d+\b/)?.[0]);
  return nums.every((n) => n != null) ? nums.map(Number) : null;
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
      const hit = list.find((l) => teamPairMatch(pTeams, (l.names || []).map(normalizeName)) !== null);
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
    const left = teamPairMatch(pTeams, hTeams);
    if (left === null) continue;
    const dt = d.detail;
    const rp = parseRound(dt?.round);
    // mapholder 的左右列跟随队伍；ct/ts 跟随阵营，换边后无法据此定位队伍。
    const maps = (dt?.maps || []).map((x, i) => {
      const columns = [x.left, x.right];
      const map = { name: x.name, left: columns[left], right: columns[1 - left] };
      const score = mapScore(map);
      const game = m.maps?.find((g) => g.position === i + 1);
      const finished = game?.status === "finished" || (score && mapFinished(score));
      const active = rp ? normalizeName(x.name) === normalizeName(rp.map)
        : game?.status === "running" || (score && score[0] + score[1] > 0);
      map.status = finished ? "finished" : active ? "running" : "not_started";
      return map;
    });
    const live = maps.find((x) => x.status === "running");
    const unknownMap = rp && !maps.some((x) => normalizeName(x.name) === normalizeName(rp.map));
    const currentMap = live?.name || (unknownMap ? rp.map : null);
    return {
      ...m,
      hltv: {
        currentMap,
        round: currentMap ? rp?.round ?? null : null,
        score: live ? mapScore(live) : null,
        maps,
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
setInterval(hltvPoll, config.hltvIntervalMs);
