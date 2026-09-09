// UI 渲染冒烟测试:默认用静态夹具(离线、确定性)执行 app.js 渲染逻辑;
// 加 --live 参数则从本机数据服务(17873)拉取真实数据。
// 运行: node tools/smoke_ui.mjs [--live]
import { readFileSync } from "node:fs";

const useLive = process.argv.includes("--live");
const code = readFileSync(new URL("../app/ui/app.js", import.meta.url), "utf8");

// 优先用静态夹具,避免测试依赖在线数据服务 / PandaScore 状态
let data;
if (useLive) {
  const resp = await fetch("http://localhost:17873/api/overview");
  if (!resp.ok) throw new Error(`数据服务不可用: HTTP ${resp.status}`);
  data = await resp.json();
  console.log("使用本机数据服务真实数据(--live)");
} else {
  data = JSON.parse(readFileSync(new URL("./fixtures/overview.json", import.meta.url), "utf8"));
  console.log("使用静态夹具 fixtures/overview.json(离线模式)");
}

const mockEl = {
  className: "",
  textContent: "",
  innerHTML: "",
  dataset: {},
  addEventListener: () => {},
  classList: { toggle: () => {} },
};

globalThis.document = {
  querySelector: () => mockEl,
  querySelectorAll: () => [],
  documentElement: { style: { setProperty: () => {} } },
};
globalThis.window = { innerWidth: 360, addEventListener: () => {}, __TAURI__: undefined };
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.fetch = async () => ({ ok: true, json: async () => data });
globalThis.setInterval = () => 0;

eval(code);

await new Promise((r) => setTimeout(r, 100));

const html = mockEl.innerHTML;
console.log("=== 渲染输出(前 1800 字符)===");
console.log(html.slice(0, 1800));
console.log("=== 冒烟断言 ===");
const checks = [
  ["有 '比赛' 相关结构", /class="match"|sched-row|empty/.test(html)],
  ["渲染了队伍名(span.tname)", /class="tname/.test(html)],
  ["包含系列比分数字", /\b[0-9]\b/.test(html)],
  ["包含地图 chip", /mapchip/.test(html)],
  ["包含 T1 徽章", /★ T1/.test(html)],
];
let pass = 0;
for (const [name, ok] of checks) {
  console.log(`  ${ok ? "✅" : "❌"} ${name}`);
  if (ok) pass++;
}
console.log(`\n${pass}/${checks.length} 通过`);
process.exit(pass === checks.length ? 0 : 1);