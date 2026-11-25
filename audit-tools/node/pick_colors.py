#!/usr/bin/env python3
"""按 WCAG 公式计算对比度，并为每个主题挑出达标的文字颜色（保持色相，只调明暗）。
用法：python3 audit-tools/node/pick_colors.py
"""
import colorsys

THEMES = {
    "light": dict(surface="#ffffff", surface2="#f1f2f4", surface3="#e9ebee", chrome="#ffffff", bg="#f5f6f8", brand_soft="#eef3ff",
                  text1="#1a1d21", text2="#5f6570", text3="#9aa1ab", brand="#2f6bff", brand_strong="#1f57e8", dark=False),
    "spring": dict(surface="#f6fbf6", surface2="#e7f3e8", surface3="#d6e9d8", chrome="#e3f1e5", bg="#edf6ee", brand_soft="#e4f3e7",
                   text1="#1d2a20", text2="#56685b", text3="#8ca093", brand="#4f9d69", brand_strong="#3b7f50", dark=False),
    "summer": dict(surface="#f4fbfc", surface2="#e2f2f5", surface3="#cfe7eb", chrome="#def0f4", bg="#e9f6f8", brand_soft="#dff1f5",
                   text1="#173038", text2="#4b6570", text3="#85a0aa", brand="#1f8a9e", brand_strong="#146a7b", dark=False),
    "autumn": dict(surface="#fffaf2", surface2="#f4e8d4", surface3="#ead8ba", chrome="#f4e6cf", bg="#f8efe0", brand_soft="#f6e8ce",
                   text1="#2d2419", text2="#6b5a44", text3="#a08e75", brand="#b7791f", brand_strong="#925e13", dark=False),
    "winter": dict(surface="#f5f9ff", surface2="#e7effa", surface3="#d5e3f3", chrome="#e4eef9", bg="#edf3fa", brand_soft="#e4edfb",
                   text1="#1b2735", text2="#4f6074", text3="#8798ab", brand="#4a7bd1", brand_strong="#3562b5", dark=False),
    "dark": dict(surface="#1e2126", surface2="#272b31", surface3="#32373f", chrome="#1e2126", bg="#16181c", brand_soft="#2a3350",
                 text1="#e8eaee", text2="#aab1bb", text3="#757d88", brand="#5b8cff", brand_strong="#7aa2ff", dark=True),
}


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def lum(c):
    def f(v):
        v /= 255
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = c
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def ratio(a, b):
    la, lb = lum(rgb(a) if isinstance(a, str) else a), lum(rgb(b) if isinstance(b, str) else b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def to_hex(c):
    return "#" + "".join(f"{max(0, min(255, round(v))):02x}" for v in c)


def adjust(hexcolor, lightness):
    """保持色相和饱和度，把亮度设为 lightness（HSL，0–1）。"""
    r, g, b = (v / 255 for v in rgb(hexcolor))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    return to_hex(tuple(v * 255 for v in colorsys.hls_to_rgb(h, lightness, s)))


def find(hexcolor, bgs, need, dark, step=0.002):
    """从当前颜色出发，向更暗（深色主题则向更亮）找，直到在所有底色上都达到 need。"""
    r, g, b = (v / 255 for v in rgb(hexcolor))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    best = None
    for i in range(0, 1000):
        nl = l - i * step if not dark else l + i * step
        if nl < 0 or nl > 1:
            break
        c = to_hex(tuple(v * 255 for v in colorsys.hls_to_rgb(h, nl, s)))
        worst = min(ratio(c, bg) for bg in bgs)
        if worst >= need:
            best = (c, worst)
            break
    return best


if __name__ == "__main__":
    main_bgs = ["surface", "surface2", "chrome", "bg", "brand_soft"]
    for name, t in THEMES.items():
        print(f"\n== {name}")
        for key in ("text2", "text3"):
            cur = t[key]
            print(f"  {key} {cur}: " + "  ".join(f"{bg}={ratio(cur, t[bg]):.2f}" for bg in main_bgs + ["surface3"]) + f"  | 白字对其={ratio('#ffffff', cur):.2f}")
        for bg in main_bgs:
            pass
        worst_bg = min(main_bgs, key=lambda bg: 1 / ratio(t["text3"], t[bg]) if ratio(t["text3"], t[bg]) else 9)
        bgs = [t[bg] for bg in main_bgs]
        b3 = find(t["text3"], bgs, 4.6, t["dark"])
        b2 = find(t["text2"], bgs, 5.5, t["dark"])
        print(f"  第三级文字 → {b3[0] if b3 else '-'}（最差底色 {b3[1]:.2f}）" if b3 else "  第三级文字：找不到")
        if b3:
            print("     " + "  ".join(f"{bg}={ratio(b3[0], t[bg]):.2f}" for bg in main_bgs + ["surface3"]))
        print(f"  第二级文字 → {b2[0] if b2 else '-'}（最差底色 {b2[1]:.2f}）" if b2 else "  第二级文字：找不到")
        print(f"  主色上放白字：brand={ratio('#ffffff', t['brand']):.2f}  brand-strong={ratio('#ffffff', t['brand_strong']):.2f}")
        bs = find(t["brand"], ["#ffffff"], 4.6, False)
        print(f"  主色要到 4.6:1 需调成 → {bs[0] if bs else '-'}（{bs[1]:.2f}）" if bs else "  主色：不需要调")
