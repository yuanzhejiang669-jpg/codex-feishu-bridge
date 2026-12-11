from __future__ import annotations

import os
from pathlib import Path
from typing import Any

SOURCE_COLORS = {
    'uia': '#E53935',             # Crisp red for native semantic UIA controls
    'ocr': '#1E88E5',             # Royal blue for standalone OCR clickable text
    'yolo': '#FB8C00',            # Vibrant amber/orange for YOLO visual icons
    'visual_fallback': '#8E24AA', # Purple for edge-based visual fallback boxes
}


def _load_font(size: int):
    from PIL import ImageFont

    candidates = []
    if os.name == 'nt':
        win_fonts = Path(os.environ.get('WINDIR', r'C:\Windows')) / 'Fonts'
        candidates.extend([
            win_fonts / 'segoeuib.ttf',
            win_fonts / 'arialbd.ttf',
            win_fonts / 'arial.ttf',
            win_fonts / 'msyhbd.ttc',
        ])
    else:
        candidates.extend([
            Path('/System/Library/Fonts/Helvetica.ttc'),
            Path('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'),
            Path('/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'),
        ])
    for candidate in candidates:
        try:
            if candidate.is_file():
                return ImageFont.truetype(str(candidate), size=size)
        except Exception:
            continue
    return ImageFont.load_default()


def _boxes_overlap(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    return not (a[2] <= b[0] or a[0] >= b[2] or a[3] <= b[1] or a[1] >= b[3])


def _choose_badge_box(
    rect: tuple[int, int, int, int],
    badge_w: int,
    badge_h: int,
    img_w: int,
    img_h: int,
    occupied: list[tuple[int, int, int, int]],
) -> tuple[int, int, int, int]:
    x1, y1, x2, y2 = rect
    candidates = [
        (x1, max(0, y1 - badge_h - 1)),                     # Top-left outside
        (x1 + 1, y1 + 1),                                   # Top-left inside
        (max(0, x2 - badge_w), max(0, y1 - badge_h - 1)),   # Top-right outside
        (x1, min(max(0, img_h - badge_h), y2 + 1)),         # Bottom-left outside
        (min(max(0, img_w - badge_w), x2 + 1), y1),         # Right edge outside
    ]
    for cx, cy in candidates:
        bx1 = max(0, min(img_w - badge_w, int(cx)))
        by1 = max(0, min(img_h - badge_h, int(cy)))
        box = (bx1, by1, bx1 + badge_w, by1 + badge_h)
        if not any(_boxes_overlap(box, prev) for prev in occupied):
            return box
    bx1 = max(0, min(img_w - badge_w, int(x1)))
    by1 = max(0, min(img_h - badge_h, int(max(0, y1 - badge_h))))
    return (bx1, by1, bx1 + badge_w, by1 + badge_h)


def render_som_image(
    img,
    elements: list[dict[str, Any]],
    *,
    max_width: int = 1600,
) -> tuple[Any, float]:
    """Render a high-contrast Set-of-Marks (SoM) annotated copy of `img`.

    Draws color-coded bounding boxes and collision-avoiding `[e1]`, `[e2]`... pill badges.
    Optionally scales the preview down to `max_width` to keep multimodal token usage low
    while preserving 1:1 physical screen coordinates in the returned element metadata.
    """
    from PIL import Image, ImageDraw

    scale = 1.0
    if max_width > 0 and img.width > max_width:
        scale = float(max_width) / float(img.width)
        target_size = (max(1, int(round(img.width * scale))), max(1, int(round(img.height * scale))))
        canvas = img.convert('RGB').resize(target_size, Image.Resampling.LANCZOS)
    else:
        canvas = img.convert('RGB').copy()

    draw = ImageDraw.Draw(canvas)
    font_size = max(12, min(18, int(round(canvas.width / 100.0))))
    font = _load_font(font_size)
    border_width = 2 if canvas.width >= 900 else 1
    occupied: list[tuple[int, int, int, int]] = []

    for el in elements:
        rect = el.get('rect')
        ref = str(el.get('ref') or '')
        if not rect or len(rect) != 4 or not ref:
            continue
        x1 = int(round(float(rect[0]) * scale))
        y1 = int(round(float(rect[1]) * scale))
        x2 = int(round(float(rect[2]) * scale))
        y2 = int(round(float(rect[3]) * scale))
        if x2 <= x1 or y2 <= y1:
            continue
        color = SOURCE_COLORS.get(str(el.get('source') or 'uia'), '#E53935')
        draw.rectangle([x1, y1, x2, y2], outline=color, width=border_width)

        try:
            tb = draw.textbbox((0, 0), ref, font=font)
            tw, th = tb[2] - tb[0], tb[3] - tb[1]
            tx_off, ty_off = tb[0], tb[1]
        except Exception:
            tw, th = len(ref) * 7, 12
            tx_off, ty_off = 0, 0

        pad_x, pad_y = 4, 2
        badge_w = tw + pad_x * 2
        badge_h = th + pad_y * 2
        bx1, by1, bx2, by2 = _choose_badge_box((x1, y1, x2, y2), badge_w, badge_h, canvas.width, canvas.height, occupied)
        occupied.append((bx1, by1, bx2, by2))
        draw.rectangle([bx1, by1, bx2, by2], fill=color)
        draw.text((bx1 + pad_x - tx_off, by1 + pad_y - ty_off), ref, fill='white', font=font)

    return canvas, scale
