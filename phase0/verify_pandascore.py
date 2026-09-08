# -*- coding: utf-8 -*-
"""
Phase 0 验证脚本 —— PandaScore 免费 API 实时比分可行性

目标:
  1. 确认免费 token 能访问 /csgo/matches/running(进行中比赛)
  2. 确认返回数据包含:两队、系列比分、地图进程、赛事名、tier、直播流
  3. 间隔采样两次,评估数据更新情况(免费层的实时性)

用法:
  uv run python verify_pandascore.py YOUR_TOKEN

拿到 token:
  1. 打开 https://app.pandascore.co/signup 注册(免费,无需信用卡)
  2. 登录后到 https://app.pandascore.co/dashboard/main 复制 API Token
  3. 把 token 作为参数传给本脚本
"""

import sys
import json
import time
import urllib.request
import urllib.parse
import urllib.error
from datetime import datetime, timezone

# Windows 控制台输出 UTF-8,避免中文乱码
if sys.stdout.encoding and "utf" not in sys.stdout.encoding.lower():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

BASE = "https://api.pandascore.co"
USER_AGENT = "cs2-overlay-phase0/0.1 (feasibility check)"

# T1 赛事 = PandaScore tier S(最高)或 A(次高)
# S: Majors / IEM / BLAST Premier; A: ESL Pro League / RMR
TIER1 = ("s", "a")


def api(path, token, params=None):
    """请求 PandaScore API,返回解析后的 JSON。"""
    qs = {"token": token}
    if params:
        qs.update(params)
    url = f"{BASE}{path}?{urllib.parse.urlencode(qs)}"
    req = urllib.request.Request(
        url, headers={"Accept": "application/json", "User-Agent": USER_AGENT}
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def summarize_match(m):
    """把一条 match 对象压缩成一行可读信息。"""
    opps = m.get("opponents") or []
    o1 = (opps[0].get("opponent", {}) if len(opps) > 0 else {})
    o2 = (opps[1].get("opponent", {}) if len(opps) > 1 else {})
    t1, t2 = o1.get("name", "?"), o2.get("name", "?")

    # 系列比分(已经打完的地图数),来自 results
    results = m.get("results") or []
    s1 = results[0].get("score") if len(results) > 0 else None
    s2 = results[1].get("score") if len(results) > 1 else None
    series = f"{s1}:{s2}" if s1 is not None and s2 is not None else "-:-"

    # 每张地图的状态(PandaScore 免费层不提供地图名与回合级比分)
    maps = []
    for g in m.get("games") or []:
        pos = g.get("position", "?")
        st = g.get("status", "?")
        win_id = (g.get("winner") or {}).get("id")
        who = ""
        if st == "finished" and win_id is not None:
            who = " " + (t1 if win_id == o1.get("id") else t2) + " 胜"
        elif st == "running":
            who = " ◀ 进行中"
        maps.append(f"图{pos}:{st}{who}")

    league = m.get("league", {}).get("name", "?")
    tournament = m.get("tournament", {})
    fmt = m.get("number_of_games")
    streams = m.get("streams_list") or []
    main_stream = next((s.get("raw_url") for s in streams if s.get("main")), None)

    return {
        "match_id": m.get("id"),
        "event": f"{league} / {tournament.get('name', '?')}",
        "tier": tournament.get("tier"),
        "teams": f"{t1}  vs  {t2}",
        "series_score": series,
        "format": f"Bo{fmt}" if fmt else "?",
        "maps": maps,
        "live_supported": (m.get("live") or {}).get("supported"),
        "main_stream": main_stream,
        "status": m.get("status"),
        "team_ids": (o1.get("id"), o2.get("id")),
    }


def fetch_running(token):
    """拉取进行中的 CS2 比赛。"""
    return api("/csgo/matches/running", token, {"per_page": 100})


def main():
    if len(sys.argv) < 2:
        print("用法: uv run python verify_pandascore.py YOUR_TOKEN")
        print("(token 在 https://app.pandascore.co/dashboard/main 查看)")
        sys.exit(1)

    token = sys.argv[1].strip()

    # ---- 第 1 次采样 ----
    print("=" * 64)
    print("[1/2] 第 1 次采样  GET /csgo/matches/running")
    print("=" * 64)
    try:
        t0 = time.time()
        running = fetch_running(token)
        elapsed = time.time() - t0
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:500]
        print(f"[失败] HTTP {e.code}: {body}")
        if e.code == 401:
            print("→ token 无效,请到 dashboard 重新复制。")
        elif e.code == 403:
            print("→ 免费层可能无权访问该端点,这本身就是关键结论。")
        elif e.code == 429:
            print("→ 触发限流(免费层 1000 次/小时,一般不会这么快)。")
        sys.exit(1)
    except Exception as e:
        print(f"[失败] 网络错误: {e}")
        sys.exit(1)

    print(f"请求耗时 {elapsed * 1000:.0f} ms,返回 {len(running)} 场比赛")
    print()

    if not running:
        print("⚠️  当前没有进行中的 CS2 比赛(数据源连通、token 有效)。")
        print("   → 免费层仍有 /matches/upcoming(赛程)可验证,继续用赛程评估。")
        print("   → 待有比赛时重跑本脚本,即可验证实时比分。")
        verify_upcoming(token)
        sys.exit(0)

    print("进行中的比赛:")
    for m in running:
        s = summarize_match(m)
        t1_mark = " ★T1" if s["tier"] in TIER1 else ""
        print("-" * 64)
        print(f"赛事: {s['event']}{t1_mark}  [tier={s['tier'] or '?'}]")
        print(f"对阵: {s['teams']}   系列比分 {s['series_score']} ({s['format']})")
        print(f"地图: {' | '.join(s['maps']) if s['maps'] else '(尚无地图数据)'}")
        print(f"live 支持: {s['live_supported']}   主直播: {s['main_stream'] or '无'}")
        print(f"match_id: {s['match_id']}")
    print()

    # ---- 第 2 次采样(15 秒后),对比比分是否变化 ----
    print("=" * 64)
    print("[2/2] 等待 15 秒后第 2 次采样,对比比分更新情况")
    print("=" * 64)
    time.sleep(15)
    try:
        running2 = fetch_running(token)
    except Exception as e:
        print(f"[失败] 第二次采样出错: {e}")
        sys.exit(1)

    ids1 = {m.get("id"): summarize_match(m) for m in running}
    ids2 = {m.get("id"): summarize_match(m) for m in running2}
    print(f"两次采样比赛数: {len(ids1)} → {len(ids2)}")
    for mid in sorted(set(ids1) | set(ids2)):
        a, b = ids1.get(mid), ids2.get(mid)
        if a and b:
            changed = "🔄 有更新" if a["series_score"] != b["series_score"] or a["maps"] != b["maps"] else "⏸ 无变化"
            print(f"  match {mid}: {a['teams']}  {a['series_score']} → {b['series_score']}  {changed}")
        elif a and not b:
            print(f"  match {mid}: {a['teams']}  (第 2 次采样中已不在 running 列表,可能已结束)")
        elif b:
            print(f"  match {mid}: {b['teams']}  (第 2 次采样新增)")

    print()
    print("=" * 64)
    print("结论参考:")
    print("  - 能看到系列比分/地图进程 → 免费层可支撑悬浮窗主卡片")
    print("  - live_supported=false     → 拿不到地图内回合比分(如 13:7),")
    print("                              只能显示'第几图进行中'+系列比分")
    print("  - 15 秒内无变化            → 正常,免费层非秒级,建议轮询间隔 ≥ 30s")
    print("  - 等 S/A 级赛事开打后重跑  → 复测 live_supported=true 时能否拿到更多数据")
    print("=" * 64)


def verify_upcoming(token):
    """无进行中比赛时,用赛程接口验证数据质量。"""
    print()
    print("--- 附带验证:GET /csgo/matches/upcoming(近期赛程)---")
    try:
        upcoming = api("/csgo/matches/upcoming", token, {"per_page": 15})
    except Exception as e:
        print(f"[失败] 赛程接口: {e}")
        return
    print(f"返回 {len(upcoming)} 场即将进行的比赛(前 15 场):")
    for m in upcoming:
        s = summarize_match(m)
        begin = m.get("begin_at", "?")
        t1_mark = " ★T1" if s["tier"] in TIER1 else ""
        print(f"  {begin}  {s['event']}{t1_mark}  {s['teams']}  {s['format']}")
    print()
    print("提示: 近期有比赛时重跑本脚本,可验证实时比分。")


if __name__ == "__main__":
    main()
