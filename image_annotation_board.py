"""Canvas based image annotation board."""
from __future__ import annotations
import json
import math
import os
import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFont, ImageOps
import folder_paths

def draw_dashed(painter, points, color, stroke):
    """Carry the dash phase across every segment of a sampled curve."""
    drawing, remaining = True, stroke * 4
    radius = stroke / 2
    for start, end in zip(points, points[1:]):
        length = math.hypot(end[0]-start[0], end[1]-start[1])
        if length == 0:
            continue
        position = 0
        while position < length:
            step = min(remaining, length-position)
            a = tuple(start[k]+(end[k]-start[k])*position/length for k in (0, 1))
            b = tuple(start[k]+(end[k]-start[k])*(position+step)/length for k in (0, 1))
            if drawing:
                painter.line([a, b], fill=color, width=stroke)
                for x, y in (a, b):
                    painter.ellipse((x-radius, y-radius, x+radius, y+radius), fill=color)
            position += step
            remaining -= step
            if remaining <= 1e-8:
                drawing = not drawing
                remaining = stroke * (4 if drawing else 3)

class ImageAnnotationBoard:
    @classmethod
    def INPUT_TYPES(cls):
        files = folder_paths.filter_files_content_types(
            os.listdir(folder_paths.get_input_directory()), ["image"]
        )
        return {"required": {
            "image": (sorted(files), {"image_upload": True}),
            "annotations": ("STRING", {"default": "[]", "multiline": False}),
        }}
    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("标注图片", "标注数据")
    FUNCTION = "draw"
    CATEGORY = "图像/标注"
    def draw(self, image, annotations="[]"):
        path = folder_paths.get_annotated_filepath(image)
        with Image.open(path) as opened:
            source = ImageOps.exif_transpose(opened).convert("RGB")
        try: items = json.loads(annotations) if annotations else []
        except json.JSONDecodeError: items = []
        canvas = source.copy(); painter = ImageDraw.Draw(canvas)
        width, height = canvas.size
        for item in items:
            color = str(item.get("color", "#ff3333")); pts = item.get("points", [])
            xy = [(int(float(x) * width), int(float(y) * height)) for x, y in pts]
            kind = item.get("kind")
            stroke = max(1, min(200, int(item.get("width", 4))))
            if kind in {"rect", "square"} and len(xy) >= 2:
                bounds = (min(xy[0][0], xy[-1][0]), min(xy[0][1], xy[-1][1]),
                          max(xy[0][0], xy[-1][0]), max(xy[0][1], xy[-1][1]))
                painter.rectangle(bounds, fill=color if item.get("fill") else None,
                                  outline=color, width=stroke)
            elif kind in {"line", "curve", "polyline"} and len(xy) >= 2:
                if item.get("line_style") == "dashed":
                    draw_dashed(painter, xy, color, stroke)
                else:
                    painter.line(xy, fill=color, width=stroke, joint="curve")
                    radius = stroke / 2
                    for x, y in (xy[0], xy[-1]):
                        painter.ellipse((x-radius, y-radius, x+radius, y+radius), fill=color)
                if item.get("arrow"):
                    end = xy[-1]
                    size = max(16, stroke * 5)
                    previous = next((p for p in reversed(xy[:-1])
                                     if math.hypot(end[0]-p[0], end[1]-p[1]) >= size), xy[0])
                    if previous != end:
                        angle = math.atan2(end[1]-previous[1], end[0]-previous[0])
                        wings = [(end[0]-size*math.cos(angle+sign*.45),
                                  end[1]-size*math.sin(angle+sign*.45)) for sign in (-1, 1)]
                        painter.polygon([end, *wings], fill=color)
            elif kind == "label" and xy:
                font = ImageFont.load_default(size=max(1, int(item.get("font_size", 22))))
                if item.get("background_color"):
                    size = max(1, int(item.get("font_size", 22)))
                    padding = max(3, round(size * .2))
                    bounds = painter.textbbox(xy[0], str(item.get("text", "A")), font=font, anchor="lt")
                    painter.rectangle((xy[0][0]-padding, xy[0][1]-padding,
                                       bounds[2]+padding, max(bounds[3], xy[0][1]+size)+padding),
                                      fill=item["background_color"])
                painter.text(xy[0], str(item.get("text", "A")), fill=color, font=font, anchor="lt")
        array = torch.from_numpy(np.asarray(canvas).astype(np.float32) / 255.0)[None]
        return (array, json.dumps(items, ensure_ascii=False, separators=(",", ":")))

NODE_CLASS_MAPPINGS = {"ImageAnnotationBoard": ImageAnnotationBoard}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageAnnotationBoard": "图片标注绘制（矩形 / 曲线 / 标签）"}
