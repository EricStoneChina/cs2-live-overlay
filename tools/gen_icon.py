# 生成 1024x1024 应用图标:深色底 + 金色准星(CS 风格)
# 运行: uv run --with pillow python tools/gen_icon.py
# 输出: app/src-tauri/app-icon.png

from PIL import Image, ImageDraw

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 圆角深色底板
R = 180
d.rounded_rectangle([40, 40, S - 40, S - 40], radius=R, fill=(13, 18, 30, 255))
d.rounded_rectangle([52, 52, S - 52, S - 52], radius=R - 12, outline=(244, 180, 0, 90), width=6)

cx = cy = S // 2
GOLD = (244, 180, 0, 255)

# 准星外环
ring_r = 200
ring_w = 26
d.ellipse([cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r], outline=GOLD, width=ring_w)

# 中心点
d.ellipse([cx - 26, cy - 26, cx + 26, cy + 26], fill=GOLD)

# 四向十字刻度
w = 24
arm = 120
gap = 150
d.rectangle([cx - w // 2, cy - gap - arm, cx + w // 2, cy - gap], fill=GOLD)          # 上
d.rectangle([cx - w // 2, cy + gap, cx + w // 2, cy + gap + arm], fill=GOLD)          # 下
d.rectangle([cx - gap - arm, cy - w // 2, cx - gap, cy + w // 2], fill=GOLD)          # 左
d.rectangle([cx + gap, cy - w // 2, cx + gap + arm, cy + w // 2], fill=GOLD)          # 右

out = "app/src-tauri/app-icon.png"
img.save(out)
print(f"已生成 {out}")
