# CS2 赛事悬浮窗(cs2-live-overlay)

在 Windows 桌面显示一个透明悬浮窗,实时展示**进行中的 T1 CS2 赛事**的比赛进程与系列比分,
支持切换显示:比赛 / 赛程 / 直播 三个面板。

技术栈:**Tauri 2(Rust + WebView2)+ 纯 HTML/CSS/JS**,常驻内存约 50MB,符合低内存要求。

## 架构

```
┌─────────────────────────────┐
│  Tauri 悬浮窗 (WebView2)     │  ← 透明、无边框、置顶、可拖拽
│  ┌─ 主卡片:当前 T1 比赛 ─┐   │
│  │ 赛事·★T1  BIG 0:1 BB  │   │
│  │ 图一结束 图二·进行中 图三  │   │
│  └──────────────────────┘   │
│  [比赛] [赛程] [直播] 面板切换 │
└──────────────┬──────────────┘
               │ fetch /api/overview (30s)
┌──────────────┴──────────────┐
│ 数据服务 server.mjs (Node)   │  ← 轮询 PandaScore,过滤 tier S/A
│ 静态 UI + JSON API 同一进程   │
└──────────────┬──────────────┘
               │ HTTPS 轮询
        PandaScore 免费 API (token)
```

- **数据服务**(`server/server.mjs`):每 30s 轮询 PandaScore,按 `tier ∈ {S, A}` 过滤出 T1 赛事,
  提供 `/api/overview`(JSON)并顺带托管前端静态文件——**一个进程搞定,省内存**。
- **悬浮窗**(`app/`):Tauri 2,透明无边框置顶窗口,加载 `app/ui`。

## 目录结构

```
cs2-live-overlay/
├── README.md
├── phase0/verify_pandascore.py   # 数据源可行性验证脚本
├── server/
│   ├── config.mjs                # token / 端口 / 轮询 / T1 范围
│   └── server.mjs                # 数据服务 + 静态托管(零依赖)
├── app/
│   ├── package.json              # @tauri-apps/cli (devDependency)
│   ├── ui/                       # 前端(纯 HTML/CSS/JS,无构建链)
│   │   ├── index.html
│   │   ├── style.css
│   │   └── app.js
│   └── src-tauri/                # Tauri 2 工程(Rust)
│       ├── Cargo.toml
│       ├── tauri.conf.json       # 透明/置顶/无边框窗口配置
│       ├── capabilities/default.json
│       └── src/{main.rs, lib.rs}
└── tools/smoke_ui.mjs            # UI 渲染冒烟测试
```

## 运行

```bash
# 1. 启动数据服务(需先启动;端口 17873)
node server/server.mjs

# 2. 开发模式启动悬浮窗(自动加载 http://localhost:17873)
cd app && npx tauri dev

# 3. (可选)打包
cd app && npx tauri build
```

浏览器预览(无 Tauri 时):直接访问 `http://localhost:17873` 即可看到悬浮窗 UI。

## 环境搭建记录(2026-09-08)

本机 C 盘空间紧张(仅 ~7GB),Rust 与 MSVC 全部安装到 **D 盘**:

| 组件 | 位置 |
|---|---|
| Rust 工具链(1.98.1) | `D:\rust\rustup` / `D:\rust\cargo`(`RUSTUP_HOME`/`CARGO_HOME` 已设用户级环境变量) |
| MSVC Build Tools + VCTools | `D:\VS2022BuildTools` |
| Windows SDK 26100 | 默认 C 盘(安装器固定路径) |

工具链验证通过:`cargo build` 最小程序链接 MSVC 并运行成功。

## 数据源验证结论(阶段 0,已实测)

- ✅ 免费 token 可访问 `/csgo/matches/running`,请求 ~900ms
- ✅ 返回:两队、系列比分、地图进程(第几图/进行中/胜者)、赛事名、`tier`、直播流
- ✅ `tier` 字段可直接过滤 T1(**S**=Major/IEM/BLAST,**A**=ESL Pro League/RMR)
- ⚠️ 免费层**不提供**地图内回合比分 → 已通过 **HLTV 抓取增强**补齐(见下)
- ⚠️ 数据非秒级,轮询间隔 ≥ 30s

## HLTV 实时小分增强(已实现)

PandaScore 免费层拿不到回合级小分(13:7 这种),所以数据服务额外用 **Playwright 真实浏览器**抓取 HLTV(绕过 Cloudflare),提供:

- 当前地图名 + 实时回合比分(如 `Inferno 11:13 R24`)
- 每张图的回合比分(地图条显示真实地图名 + 分数)
- 仅在有进行中 T1 比赛时抓取;每次抓取临时启动浏览器、结束后关闭,**不常驻占用内存**
- 抓取间隔 60s(`server/config.mjs` → `hltvIntervalMs`)
- 环境要求:`PLAYWRIGHT_BROWSERS_PATH` 指向已装 Chromium 的目录(本机为 `D:\Downloads\ms-playwright`)

## 已知限制与后续路线

1. **点击穿透**:当前悬浮窗可拖拽但会挡住下方;需要时开启 `set_ignore_cursor_events` 穿透模式。
2. **开机自启/托盘**:后续加 Tauri autostart 插件 + 托盘菜单。
3. **token 安全**:token 曾出现在对话中,建议到 PandaScore Dashboard 重置后更新 `server/config.mjs`。
4. HLTV 抓取依赖反爬绕过,若 HLTV 增强防护可能失效;届时降级为仅显示系列比分。
