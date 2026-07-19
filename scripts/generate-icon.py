"""Generate Neo Windows icons from the supplied two-layer forward-cursor identity."""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

SIZE = 512
SCALE = 4
NEO_BLUE = (37, 99, 235, 255)
NEO_ACCENT = (96, 181, 255, 255)


def scaled(points, scale=SCALE):
    return [(round(x * scale), round(y * scale)) for x, y in points]


def draw_mark(canvas: Image.Image, box: tuple[int, int, int, int]) -> None:
    left, top, right, bottom = box
    width, height = right - left, bottom - top
    # Coordinates match assets/neo-mark.svg, sampled as soft polygons and
    # supersampled before downscaling so every Windows icon size stays rounded.
    accent = [
        (28, 12), (23, 10), (18, 14), (17, 20), (40, 104), (42, 110),
        (49, 112), (55, 108), (113, 67), (118, 63), (118, 57), (113, 52),
    ]
    blue = [
        (28, 12), (23, 10), (18, 14), (17, 20), (40, 104), (42, 110),
        (49, 112), (55, 108), (89, 68), (93, 62), (91, 56), (87, 52),
    ]

    def project(points):
        return [
            (left + x / 120 * width, top + y / 120 * height)
            for x, y in points
        ]

    glow_mask = Image.new("L", canvas.size, 0)
    ImageDraw.Draw(glow_mask).polygon(scaled(project(accent), 1), fill=190)
    glow = Image.new("RGBA", canvas.size, (37, 99, 235, 0))
    glow.putalpha(glow_mask.filter(ImageFilter.GaussianBlur(radius=28)))
    canvas.alpha_composite(glow)
    draw = ImageDraw.Draw(canvas)
    draw.polygon(project(accent), fill=NEO_ACCENT)
    draw.polygon(project(blue), fill=NEO_BLUE)
    draw.polygon(project([(46, 25), (88, 57), (91, 61), (91, 64), (87, 52)]), fill=(140, 203, 255, 175))


def draw_icon(size: int) -> Image.Image:
    work_size = size * SCALE
    image = Image.new("RGBA", (work_size, work_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    margin = round(work_size * 0.055)
    radius = round(work_size * 0.22)
    draw.rounded_rectangle(
        (margin, margin, work_size - margin, work_size - margin),
        radius=radius,
        fill=(4, 10, 20, 255),
        outline=(31, 48, 72, 255),
        width=max(1, round(work_size * 0.004)),
    )
    draw_mark(image, (round(work_size * .25), round(work_size * .2), round(work_size * .77), round(work_size * .82)))
    return image.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    assets = Path(__file__).resolve().parent.parent / "assets"
    assets.mkdir(exist_ok=True)
    master = draw_icon(SIZE)
    master.save(assets / "icon.png")
    sizes = [16, 24, 32, 48, 64, 128, 256]
    master.save(assets / "icon.ico", format="ICO", sizes=[(value, value) for value in sizes])
    draw_icon(32).save(assets / "tray-icon.png")
    print("Created Neo mark assets: icon.png, icon.ico, tray-icon.png")


if __name__ == "__main__":
    main()
