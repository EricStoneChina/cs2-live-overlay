// CS2 Live Overlay — 前端逻辑
// 每 30s 拉取本地数据服务 /api/overview,渲染三个可切换面板

const API = "http://localhost:17873/api/overview";
const POLL_MS = 30_000;

const state = { running: [], upcoming: [], updatedAt: null, lastError: null };
let currentView = "live";

const $ = (s) => document.querySelector(s);
const view = $("#view");

// ---------- 工具 ----------
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function fmtTime(iso) {
  if (!iso) return "--:--";
  return new Date(iso).toLocaleTimeString("zh-CN", {
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

const CN_NUM = "一二三四五六";

function empty(emoji, text) {
  return `<div class="empty"><div class="big">${emoji}</div>${escapeHtml(text)}</div>`;
}

// ---------- 渲染:主比赛 ----------
function mapHtml(m, idx) {
  const n = CN_NUM[idx] ?? idx + 1;
  if (m.status === "running") return `<div class="mapchip live">图${n}·进行中</div>`;
  if (m.status === "finished") return `<div class="mapchip win">图${n}·结束</div>`;
  return `<div class="mapchip">图${n}</div>`;
}

function teamHtml(t) {
  const img = t.logo ? `<img src="${escapeHtml(t.logo)}" alt="" />` : "";
  const cls = t.logo ? "" : "missing";
  return `${img}<span class="tname ${cls}">${escapeHtml(t.name)}</span>`;
}

// 用 HLTV 小分渲染地图条(真实地图名 + 回合比分)
function mapsFromHltv(maps, currentMap) {
  return maps
    .map((x) => {
      const ln = x.left?.match(/(\d+)/)?.[1];
      const rn = x.right?.match(/(\d+)/)?.[1];
      const has = ln != null && rn != null;
      const live = has && x.name === currentMap;
      if (live) return `<div class="mapchip live">${escapeHtml(x.name)} ${ln}:${rn}</div>`;
      if (has) return `<div class="mapchip win">${escapeHtml(x.name)} ${ln}:${rn}</div>`;
      return `<div class="mapchip">${escapeHtml(x.name)}</div>`;
    })
    .join("");
}

// 当前地图的回合比分(从地图列表提取,比记分板稳定)
function currentMapScore(hltv) {
  if (!hltv) return null;
  const cm = (hltv.maps || []).find((x) => x.name === hltv.currentMap);
  const ln = cm?.left?.match(/(\d+)/)?.[1];
  const rn = cm?.right?.match(/(\d+)/)?.[1];
  return ln != null && rn != null ? [ln, rn] : null;
}

function matchCard(m) {
  const [a, b] = m.teams;
  const hltv = m.hltv;
  const liveScore = currentMapScore(hltv) ?? (hltv?.score?.length ? hltv.score : null);
  // 小分行:当前地图 + 实时回合比分
  const liveScoreHtml = liveScore
    ? `<div class="live-score">${hltv.currentMap ? `<span class="map">🔥 ${escapeHtml(hltv.currentMap)}</span>` : "当前地图"} <b>${liveScore[0]}</b> : <b>${liveScore[1]}</b>${hltv.round ? `<span class="r">R${hltv.round}</span>` : ""}</div>`
    : "";
  const mapsHtml = hltv?.maps?.length
    ? mapsFromHltv(hltv.maps, hltv.currentMap)
    : m.maps.map(mapHtml).join("");
  return `
  <div class="match">
    <div class="match-head">
      <span class="evt">${escapeHtml(m.league)} / ${escapeHtml(m.tournament)}</span>
      <span class="badge">★ T1</span>
      <span class="map-progress">${m.format || ""}${hltv?.score ? "" : " · 无小分"}</span>
    </div>
    <div class="scoreboard">
      <div class="team">${teamHtml(a)}</div>
      <div class="score">
        <span class="s">${m.seriesScore[0] ?? "-"}</span>
        <span class="colon">:</span>
        <span class="s">${m.seriesScore[1] ?? "-"}</span>
      </div>
      <div class="team right">${teamHtml(b)}</div>
    </div>
    ${liveScoreHtml}
    <div class="maps">${mapsHtml}</div>
  </div>`;
}

function renderLive() {
  const running = state.running;
  if (!running.length) {
    // 无进行中比赛时,给一条下一场预告
    const next = state.upcoming[0];
    const hint = next
      ? `<br/><span style="font-size:11px;color:var(--muted)">下一场 ${fmtTime(next.beginAt)} ${escapeHtml(next.teams.map((t) => t.name).join(" vs "))}</span>`
      : "";
    return empty("🎮", "当前无进行中 T1 比赛") + hint;
  }
  return running.map(matchCard).join("");
}

// ---------- 渲染:赛程 ----------
function renderSchedule() {
  const list = state.upcoming;
  if (!list.length) return empty("📅", "近期没有 T1 赛程");
  return list
    .map(
      (m) => `
    <div class="sched-row">
      <span class="time">${fmtTime(m.beginAt)}</span>
      <span class="teams">${escapeHtml(m.teams.map((t) => t.name).join("  vs  "))}</span>
      <span class="fmt">${m.format || ""}</span>
      <span class="evt">${escapeHtml(m.league)}</span>
    </div>`
    )
    .join("");
}

// ---------- 渲染:直播 ----------
function renderStreams() {
  const rows = [];
  for (const m of state.running)
    for (const s of m.streams) rows.push({ m, s, live: true });
  for (const m of state.upcoming)
    for (const s of m.streams) rows.push({ m, s, live: false });
  if (!rows.length) return empty("📺", "暂无直播流");
  return rows
    .map(
      (r) => `
    <div class="stream-row">
      <span class="live-tag" style="background:${r.live ? "var(--red)" : "#555d6b"}">${r.live ? "LIVE" : "待播"}</span>
      <span class="s-name">${escapeHtml(r.m.teams.map((t) => t.name).join(" vs "))}</span>
      <a href="${escapeHtml(r.s.url)}" target="_blank" rel="noopener">打开 ▶</a>
    </div>`
    )
    .join("");
}

// ---------- 主渲染 ----------
function render() {
  if (currentView === "live") view.innerHTML = renderLive();
  else if (currentView === "schedule") view.innerHTML = renderSchedule();
  else view.innerHTML = renderStreams();
}

// ---------- 状态与轮询 ----------
function setOnline(ok) {
  const dot = $("#statusDot");
  dot.className = "dot " + (ok ? "on" : "off");
}

async function refresh() {
  try {
    const resp = await fetch(API, { cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();
    state.running = data.running || [];
    state.upcoming = data.upcoming || [];
    state.updatedAt = data.updatedAt;
    state.lastError = data.lastError;
    setOnline(true);
    $("#updatedAt").textContent = fmtTime(state.updatedAt);
  } catch (e) {
    setOnline(false);
    $("#updatedAt").textContent = "离线";
    state.lastError = String(e.message || e);
  }
  render();
}

// ---------- 面板切换 ----------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentView = btn.dataset.view;
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    render();
  });
});

// ---------- 窗口控制(拖拽 / 最小化 / 关闭) ----------
const win = () => window.__TAURI__?.window.getCurrentWindow();
document.querySelector(".bar")?.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || e.target.closest("button")) return;
  win()?.startDragging();
});
document.querySelector("#btnMin")?.addEventListener("click", () => win()?.minimize());
document.querySelector("#btnClose")?.addEventListener("click", () => win()?.close());

// ---------- 启动 ----------
refresh();
setInterval(refresh, POLL_MS);
