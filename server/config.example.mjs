// 配置模板:复制为 config.mjs 并填入你自己的 token
export default {
  token: "PASTE_YOUR_PANDASCORE_TOKEN_HERE",
  port: 17873,
  pollIntervalMs: 30_000,
  tiers: ["s", "a"],
  upcomingDays: 3,
  // HLTV 小分增强:抓取间隔(毫秒)。只有检测到进行中 T1 比赛才抓取
  hltvIntervalMs: 60_000,
};
