import json
import sys
from pathlib import Path


def render_som(input_png: str, output_png: str, elements_json: str, max_width: int = 960) -> dict:
    from PIL import Image, ImageDraw, ImageFont

    elements = json.loads(Path(elements_json).read_text(encoding="utf-8"))
    img = Image.open(input_png).convert("RGBA")
    orig_w, orig_h = img.size
    scale = 1.0
    if max_width > 0 and orig_w > max_width:
        scale = max_width / float(orig_w)
        img = img.resize((max(1, int(round(orig_w * scale))), max(1, int(round(orig_h * scale)))), Image.LANCZOS)

    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    try:
        font = ImageFont.truetype("arial.ttf", 14)
    except Exception:
        font = ImageFont.load_default()

    palette = {
        "input": ((22, 163, 74, 235), (22, 163, 74, 34)),
        "button": ((220, 38, 38, 235), (220, 38, 38, 28)),
        "icon_button": ((234, 88, 12, 235), (234, 88, 12, 30)),
        "switch": ((37, 99, 235, 235), (37, 99, 235, 30)),
        "checkbox": ((37, 99, 235, 235), (37, 99, 235, 30)),
    }
    default_colors = ((107, 114, 128, 220), (107, 114, 128, 20))
    occupied = []

    def overlaps(a, b):
        return not (a[2] <= b[0] or a[0] >= b[2] or a[3] <= b[1] or a[1] >= b[3])

    img_w, img_h = img.size
    count = 0
    for el in elements:
        bounds = el.get("bounds")
        ref = str(el.get("ref") or "")
        if not bounds or len(bounds) != 4 or not ref:
            continue
        x1 = max(0, min(img_w - 1, int(round(bounds[0] * scale))))
        y1 = max(0, min(img_h - 1, int(round(bounds[1] * scale))))
        x2 = max(x1 + 1, min(img_w, int(round(bounds[2] * scale))))
        y2 = max(y1 + 1, min(img_h, int(round(bounds[3] * scale))))
        border_col, fill_col = palette.get(el.get("role"), default_colors)
        if el.get("is_password"):
            border_col = (185, 28, 28, 250)
            fill_col = (185, 28, 28, 60)

        draw.rectangle([x1, y1, x2, y2], fill=fill_col, outline=border_col, width=2)
        bbox = draw.textbbox((0, 0), ref, font=font)
        tw = max(14, bbox[2] - bbox[0]) + 8
        th = max(14, bbox[3] - bbox[1]) + 4
        candidates = [
            (x1, max(0, y1 - th)),
            (x1, y1),
            (max(0, x2 - tw), max(0, y1 - th)),
            (x1, min(img_h - th, y2)),
        ]
        chosen = candidates[0]
        for cx, cy in candidates:
            rect = (cx, cy, min(img_w, cx + tw), min(img_h, cy + th))
            if not any(overlaps(rect, prev) for prev in occupied):
                chosen = (cx, cy)
                break
        bx, by = chosen
        badge = (bx, by, min(img_w, bx + tw), min(img_h, by + th))
        occupied.append(badge)
        draw.rectangle(badge, fill=border_col)
        draw.text((bx + 4, by + 1), ref, fill=(255, 255, 255, 255), font=font)
        count += 1

    out = Image.alpha_composite(img, overlay).convert("RGB")
    Path(output_png).parent.mkdir(parents=True, exist_ok=True)
    out.save(output_png, format="PNG", optimize=True)
    return {"ok": True, "path": output_png, "annotated_count": count, "width": img_w, "height": img_h}


if __name__ == "__main__":
    if len(sys.argv) < 4:
        print(json.dumps({"ok": False, "error": "usage: som-annotate.py <in.png> <out.png> <elements.json> [max_width]"}))
        sys.exit(2)
    max_w = int(sys.argv[4]) if len(sys.argv) > 4 else 960
    print(json.dumps(render_som(sys.argv[1], sys.argv[2], sys.argv[3], max_w), ensure_ascii=False))
