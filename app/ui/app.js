// CS2 Live Overlay — 前端逻辑
// 每 30s 拉取本地数据服务 /api/overview,渲染四个可切换面板(比赛/赛程/设置)

const API = "http://localhost:17873/api/overview";
const POLL_MS = 30_000;

const state = { running: [], upcoming: [], updatedAt: null, lastError: null };
let currentView = "live";
// 窄窗口时用队伍缩写(PANDA 官方 acronym 字段,如 PARIVISION→PRV、GamerLegion→GL)
let narrowMode = window.innerWidth < 340;
// 设置(持久化到 localStorage)
const settings = {
  opacity: Number(localStorage.getItem("cs2l-opacity") || 92),
};

const $ = (s) => document.querySelector(s);
const view = $("#view");
const win = () => window.__TAURI__?.window?.getCurrentWindow?.();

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

const CN_NUM = "一二三四五";

function empty(emoji, text) {
  return `<div class="empty"><div class="big">${emoji}</div>${escapeHtml(text)}</div>`;
}

// BO 决胜所需胜场:Bo3→2,Bo5→3
function seriesNeeded(format) {
  const n = parseInt(String(format).replace(/\D/g, ""), 10);
  return n ? Math.floor(n / 2) + 1 : Infinity;
}

// ---------- 渲染:主比赛 ----------
function mapHtml(m, idx, seriesDone) {
  const n = CN_NUM[idx] ?? idx + 1;
  if (!seriesDone && m.status === "running") return `<div class="mapchip live">图${n}·进行中</div>`;
  if (m.status === "finished") return `<div class="mapchip win">图${n}·结束</div>`;
  return `<div class="mapchip">图${n}</div>`;
}

function teamHtml(t) {
  const useShort = narrowMode && t.acronym;
  const label = useShort ? t.acronym : t.name || "待定";
  const img = t.logo ? `<img src="${escapeHtml(t.logo)}" alt="" />` : "";
  const cls = t.logo ? "" : "missing";
  return `${img}<span class="tname ${cls}" title="${escapeHtml(t.name)}">${escapeHtml(label)}</span>`;
}

// 用 HLTV 小分渲染地图条(真实地图名 + 回合比分)
function mapsFromHltv(maps, currentMap) {
  return maps
    .map((x) => {
      const score = mapScore(x);
      const suffix = score ? ` ${score[0]}:${score[1]}` : "";
      if (currentMap && x.name === currentMap) return `<div class="mapchip live">${escapeHtml(x.name)}${suffix}</div>`;
      if (x.status === "finished" || (!x.status && score)) return `<div class="mapchip win">${escapeHtml(x.name)}${suffix}</div>`;
      return `<div class="mapchip">${escapeHtml(x.name)}</div>`;
    })
    .join("");
}

function mapScore(x) {
  const nums = [x.left, x.right].map((v) => String(v ?? "").match(/\b\d+\b/)?.[0]);
  return nums.every((n) => n != null) ? nums.map(Number) : null;
}

// 同一图只数一次。优先采用官方胜者，缺少时才用已按队伍排序的完赛小分。
function seriesWins(m) {
  const wins = [0, 0];
  const decided = new Set();
  for (const [index, game] of (m.maps || []).entries()) {
    if (game.status !== "finished" || game.winnerId == null) continue;
    const side = m.teams.findIndex((t) => t.id === game.winnerId);
    const position = game.position ?? index + 1;
    if (side < 0 || decided.has(position)) continue;
    wins[side]++;
    decided.add(position);
  }
  (m.hltv?.maps || []).forEach((map, i) => {
    if (decided.has(i + 1) || map.name === m.hltv.currentMap) return;
    if (map.status && map.status !== "finished") return;
    const score = mapScore(map);
    if (score && score[0] !== score[1]) wins[score[0] > score[1] ? 0 : 1]++;
  });
  // 不将两种来源的胜场相加。官方总分可能早于逐图结果，也可能稍滞后。
  const reported = m.seriesScore || [];
  const total = Number(reported[0] ?? 0) + Number(reported[1] ?? 0);
  return wins[0] + wins[1] > total && wins.every((n, i) => n >= (reported[i] ?? 0))
    ? wins : reported;
}

function matchCard(m) {
  const [a, b] = m.teams;
  const hltv = m.hltv;

  const wins = seriesWins(m);
  const done = m.status === "finished" || (m.winnerId != null && m.teams.some((t) => t.id === m.winnerId))
    || wins.some((n) => n >= seriesNeeded(m.format));
  const running = m.maps?.find((x) => x.status === "running" && hltv?.maps?.[x.position - 1]?.status !== "finished");
  const pos = running?.position;
  const currentMap = hltv?.currentMap || (pos && (hltv?.maps?.[pos - 1]?.name || `第${CN_NUM[pos - 1] ?? pos}图`));
  let statusHtml = "";
  if (done) {
    statusHtml = `<div class="live-score done">🏁 比赛结束</div>`;
  } else if (currentMap) {
    const score = hltv?.currentMap && hltv.score;
    const overtime = hltv?.round > 24 || (score && Math.min(...score) >= 12);
    statusHtml = `<div class="live-score">
      <span class="map">🔥 ${escapeHtml(currentMap)} · ${overtime ? "加时" : "进行中"}</span>
      ${score ? `<b>${score[0]}</b> : <b>${score[1]}</b>` : ""}${hltv?.round ? `<span class="r">R${hltv.round}</span>` : ""}
    </div>`;
  } else if (hltv || wins.some((n) => n > 0)) {
    const next = hltv?.maps?.find((x) => x.status === "not_started" || (!x.status && !mapScore(x)));
    const label = wins.some((n) => n > 0) ? "图间休息" : "准备中";
    statusHtml = `<div class="live-score between">🔁 ${label}${next?.name ? ` · 下一图 ${escapeHtml(next.name)}` : ""}</div>`;
  }

  const mapsHtml = hltv?.maps?.length
    ? mapsFromHltv(hltv.maps, done ? null : currentMap)
    : (m.maps || []).map((map, i) => mapHtml(map, i, done)).join("");

  return `
  <div class="match">
    <div class="match-head">
      <span class="evt">${escapeHtml(m.league)} / ${escapeHtml(m.tournament)}</span>
      <span class="badge">★ T1</span>
      <span class="map-progress">${m.format || ""}</span>
    </div>
    <div class="scoreboard">
      <div class="team">${teamHtml(a)}</div>
      <div class="score">
        <span class="s">${wins[0] ?? "-"}</span>
        <span class="colon">:</span>
        <span class="s">${wins[1] ?? "-"}</span>
      </div>
      <div class="team right">${teamHtml(b)}</div>
    </div>
    ${statusHtml}
    <div class="maps">${mapsHtml}</div>
  </div>`;
}

function renderLive() {
  const running = state.running;
  if (!running.length) {
    const next = state.upcoming[0];
    const hint = next
      ? `<br/><span style="font-size:11px;color:var(--muted)">下一场 ${fmtTime(next.beginAt)} ${escapeHtml(next.teams.map((t) => t.name || "待定").join(" vs "))}</span>`
      : "";
    return empty("🎮", "当前无进行中 T1 比赛") + hint;
  }
  return running.map(matchCard).join("");
}

// ---------- 渲染:赛程 ----------
// 日期标签:今天/明天/月日+周几
function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const sd = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - sd) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  return `${d.getMonth() + 1}月${d.getDate()}日 周${"日一二三四五六"[d.getDay()]}`;
}

function schedRow(m) {
  // 补足到 2 队,缺失的对手显示 TBD
  const names = [0, 1].map((i) => m.teams[i]?.name || "TBD");
  return `
  <div class="sched-row">
    <span class="time">${fmtTime(m.beginAt)}</span>
    <span class="teams">${escapeHtml(names.join("  vs  "))}</span>
    <span class="fmt">${m.format || ""}</span>
    <span class="evt">${escapeHtml(m.league)}</span>
  </div>`;
}

function renderSchedule() {
  const list = state.upcoming;
  if (!list.length) return empty("📅", "近期没有 T1 赛程");
  // 按日期分组,今天/明天等用分割线隔开(避免跨天时间看起来"回退")
  const groups = new Map();
  for (const m of list) {
    const key = m.beginAt ? m.beginAt.slice(0, 10) : "未知";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  let html = "";
  for (const items of groups.values()) {
    const label = items[0]?.beginAt ? dayLabel(items[0].beginAt) : "未知";
    html += `<div class="sched-group"><div class="sched-label">${escapeHtml(label)}</div>${items.map(schedRow).join("")}</div>`;
  }
  return html;
}

// ---------- 渲染:设置 ----------
function renderSettings() {
  return `
  <div class="set-item">
    <label>窗口不透明度</label>
    <div class="set-row">
      <input type="range" id="opacity" min="40" max="100" value="${settings.opacity}" />
      <span id="opacityVal" class="set-val">${settings.opacity}%</span>
    </div>
    <div class="set-note">40% 很透 → 100% 完全不透明</div>
  </div>
  <div class="set-item">
    <label class="set-row">
      <input type="checkbox" id="autostart" />
      <span>开机自启动</span>
    </label>
    <div class="set-note">随系统启动自动运行悬浮窗与数据服务</div>
  </div>`;
}

function bindSettings() {
  const slider = $("#opacity");
  const val = $("#opacityVal");
  if (slider) {
    const apply = () => {
      const v = Number(slider.value);
      settings.opacity = v;
      val.textContent = v + "%";
      localStorage.setItem("cs2l-opacity", v);
      applyOpacity(v);
    };
    slider.addEventListener("input", apply);
    apply();
  }
  // 开机自启动开关
  const auto = $("#autostart");
  if (auto) {
    window.__TAURI__?.core
      ?.invoke("get_autostart")
      .then((v) => (auto.checked = !!v))
      .catch(() => {});
    auto.addEventListener("change", () => {
      window.__TAURI__?.core
        ?.invoke(auto.checked ? "enable_autostart" : "disable_autostart")
        .catch((e) => console.error("autostart:", e));
    });
  }
}

// ---------- 主渲染 ----------
function render() {
  if (currentView === "live") view.innerHTML = renderLive();
  else if (currentView === "schedule") view.innerHTML = renderSchedule();
  else {
    view.innerHTML = renderSettings();
    bindSettings();
  }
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
// 安全调用 Tauri 窗口 API:任何同步异常或 Promise 拒绝都吞掉,绝不阻断主循环
function safeWin(fn) {
  try {
    const w = win();
    if (!w) return undefined;
    Promise.resolve(fn(w)).catch((e) => console.error("window API error:", e));
  } catch (e) {
    console.error("window API error:", e);
  }
  return undefined;
}

document.querySelector(".bar")?.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || e.target.closest("button")) return;
  safeWin((w) => w.startDragging());
});
document.querySelector("#btnMin")?.addEventListener("click", () => safeWin((w) => w.minimize()));
document.querySelector("#btnClose")?.addEventListener("click", () => safeWin((w) => w.close()));

// 窗口变窄 → 切换队伍名缩写模式
window.addEventListener("resize", () => {
  const nowNarrow = window.innerWidth < 340;
  if (nowNarrow !== narrowMode) {
    narrowMode = nowNarrow;
    render();
  }
});

// ---------- 透明度 ----------
// 通过 CSS 变量控制悬浮窗内容背景透明度(纯前端实现,不依赖 Tauri 窗口 API)
function applyOpacity(v) {
  document.documentElement.style.setProperty("--card-alpha", (v / 100).toFixed(2));
}

// ---------- 启动 ----------
// 必须先跑 refresh(哪怕 Tauri API 报错也不影响数据加载)
refresh();
setInterval(refresh, POLL_MS);
applyOpacity(settings.opacity);
