import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// 仅加载实际的匹配和轮询函数，跳过配置、浏览器导入、HTTP 和定时任务。
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const source = read("../server/server.mjs");
const scraper = read("../server/hltv/scraper.mjs");
function server(list = [], details = []) {
  let calls = 0;
  const api = vm.runInNewContext(`
    ${scraper.slice(scraper.indexOf("export function normalizeName") + "export ".length)}
    ${source.slice(source.indexOf("function normalizeMatch"), source.indexOf("// ---------------- HTTP"))}
    ({ state, normalizeMatch, attachHltv, hltvPoll, teamPairMatch })
  `, {
    scrapeHltvList: async () => { calls++; return list; },
    scrapeHltvMatches: (hrefs) => details.filter((entry) => hrefs.includes(entry.href)),
  });
  return { ...api, calls: () => calls };
}

const el = { addEventListener() {} };
const card = vm.runInNewContext(read("../app/ui/app.js") + "\nmatchCard", {
  document: {
    querySelector: () => el, querySelectorAll: () => [],
    documentElement: { style: { setProperty() {} } },
  },
  localStorage: { getItem() {} }, window: { innerWidth: 360, addEventListener() {} },
  fetch: async () => ({ ok: true, json: async () => ({}) }), setInterval() {},
});

const names = ["Amber", "Blue"];
const arena = ["Mirage", "Nuke", "Ancient", "Train", "Dust II"];
function match(scores, { bo = 3, reverse = false, series = [0, 0], details = {}, games = [], status = "running" } = {}) {
  const { normalizeMatch, state, attachHltv } = server();
  const m = normalizeMatch({
    status, games, number_of_games: bo,
    opponents: names.map((name, id) => ({ opponent: { id, name } })),
    results: series.map((score, team_id) => ({ team_id, score })).reverse(),
  });
  const maps = arena.slice(0, bo).map((name, i) => {
    const [a, b] = (scores[i] || []).map(String);
    return { name, left: reverse ? b : a, right: reverse ? a : b };
  });
  state.hltv.details.test = { teams: reverse ? [...names].reverse() : names, detail: { maps, ...details } };
  return JSON.parse(JSON.stringify(attachHltv(m)));
}

function check(m, expected, label) {
  const html = card(m);
  assert.deepEqual(Array.from(html.matchAll(/class="s">(\d+)</g), (x) => +x[1]), expected);
  assert.match(html, /Amber[\s\S]+class="score"[\s\S]+Blue/);
  assert.match(html, label);
  assert.equal(html.includes("比赛结束"), label.test("比赛结束"));
  return html;
}

test("BO3 1:1、BO5 2:1 图间，BO3 2:0 或 0:2 才结束", () => {
  check(match([[13, 9], [7, 13]]), [1, 1], /图间休息 · 下一图 Ancient/);
  check(match([[13, 9], [7, 13], [16, 14]], { bo: 5 }), [2, 1], /图间休息 · 下一图 Train/);
  check(match([[13, 9], [13, 11]]), [2, 0], /比赛结束/);
  check(match([[11, 13], [14, 16]], { reverse: true }), [0, 2], /比赛结束/);
});

test("官方完赛信号和按队伍对齐的大分可独立判定，不重复计算胜图", () => {
  check(match([], { status: "finished", series: [1, 0] }), [1, 0], /比赛结束/);
  check(match([], { series: [0, 2] }), [0, 2], /比赛结束/);
  const games = [0, 1].map((id) => ({ position: id + 1, winner: { id }, status: "finished" }));
  check(match([[13, 8], [10, 13]], { games }), [1, 1], /图间休息/);
  const m = match([], { games });
  delete m.hltv;
  check(m, [1, 1], /图间休息/);
});

test("反向队名同步重排每图和当前比分，换边只改变阵营", () => {
  for (const [ct, ts] of [["4", "9"], ["9", "4"]]) {
    const m = match([[8, 13], [9, 4]], { reverse: true, details: { round: "14 - Nuke", ct, ts } });
    assert.deepEqual(m.hltv.score, [9, 4]);
    assert.deepEqual(m.hltv.maps.slice(0, 2).map((x) => [x.left, x.right]), [["8", "13"], ["9", "4"]]);
    const html = check(m, [0, 1], /Nuke · 进行中/);
    assert.match(html, /<b>9<\/b> : <b>4<\/b>.*R14/);
    assert.match(html, /Mirage 8:13.*Nuke 9:4/);
  }
});

test("无队伍列时不猜 CT/T 小分，也不把图间数据当成新图", () => {
  for (const reverse of [false, true]) {
    const m = match([[13, 8]], { reverse, details: { ct: "7", ts: "3", round: "11 - Nuke" } });
    assert.equal(m.hltv.score, null);
    const html = check(m, [1, 0], /Nuke · 进行中/);
    assert.match(html, /R11/);
    assert.doesNotMatch(html, /<b>|7:3|3:7/);
  }
  check(match([[13, 11]], { details: { ct: "13", ts: "11" } }), [1, 0], /图间休息/);
});

test("加时中没有 round 也不计胜场，打完加时才计分", () => {
  for (const score of [[12, 12], [13, 12], [15, 13], [15, 15], [16, 15], [18, 16]]) {
    const m = match([[13, 7], score]);
    assert.deepEqual(m.hltv.score, score);
    check(m, [1, 0], /Nuke · 加时/);
  }
  check(match([[13, 7], [19, 17]], { details: { round: "36 - Nuke" } }), [2, 0], /比赛结束/);
});

test("拒绝不明确排列，无比赛时清除缓存并暂停抓取", async () => {
  const api = server();
  assert.equal(api.teamPairMatch(["", "b"], ["", "b"]), null);
  assert.equal(api.teamPairMatch(["amber", "amberx"], ["amberxy", "amberxx"]), null);
  api.state.hltv.details.old = {};
  await api.hltvPoll();
  assert.equal(api.calls(), 0);
  assert.equal(Object.keys(api.state.hltv.details).length, 0);
  api.state.running = [match([])];
  await api.hltvPoll();
  assert.equal(api.calls(), 1);
});

test("列表两种排列均可选中，详情标题缺失时沿用列表方向", async () => {
  for (const reverse of [false, true]) {
    const teams = reverse ? [...names].reverse() : names;
    const maps = [{ name: "Mirage", left: reverse ? "7" : "6", right: reverse ? "6" : "7" }];
    const api = server([{ href: "test", names: teams }], [{ href: "test", teams: [], detail: { maps } }]);
    const m = match([]);
    delete m.hltv;
    api.state.running = [m];
    await api.hltvPoll();
    const merged = api.attachHltv(m);
    assert.deepEqual([...merged.hltv.score], [6, 7]);
    assert.match(check(merged, [0, 0], /Mirage · 进行中/), /Mirage 6:7/);
  }
});
