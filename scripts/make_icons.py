"""Génère l'icône, l'écran de démarrage et le son des rappels de l'appli Android,
ainsi que les icônes de l'application Windows (dossier desktop/).

Usage : python3 scripts/make_icons.py   (à lancer depuis la racine du dépôt)
Les fichiers produits sont déjà dans le dépôt ; ce script sert seulement à les refaire.
"""
import math
import struct
import wave
from pathlib import Path

from PIL import Image, ImageDraw

RES = Path("android/app/src/main/res")
NAVY = (11, 31, 75, 255)
PINK = (224, 17, 95, 255)
WHITE = (255, 255, 255, 255)
RING = (196, 205, 230, 255)
S = 1024  # dessin en haute définition puis réduction


def calendar(draw, box, mono=False):
    """Dessine le calendrier dans la boîte (x0, y0, x1, y1)."""
    x0, y0, x1, y1 = box
    w = x1 - x0
    u = w / 560  # unité : la carte fait 560 unités de large
    r = 70 * u
    card = WHITE
    hole = (0, 0, 0, 0) if mono else NAVY
    band = (0, 0, 0, 0) if mono else PINK
    draw.rounded_rectangle(box, radius=r, fill=card)
    band_bottom = y0 + 150 * u
    if mono:
        # trait transparent sous le bandeau pour garder la lecture en monochrome
        draw.rectangle((x0, band_bottom, x1, band_bottom + 24 * u), fill=(0, 0, 0, 0))
    else:
        draw.rounded_rectangle((x0, y0, x1, band_bottom + r), radius=r, fill=band)
        draw.rectangle((x0, band_bottom, x1, band_bottom + r + 2), fill=card)
    # anneaux
    for cx in (x0 + 150 * u, x1 - 150 * u):
        draw.rounded_rectangle((cx - 26 * u, y0 - 50 * u, cx + 26 * u, y0 + 60 * u), radius=26 * u,
                               fill=WHITE if mono else RING)
    # grille de jours : 4 colonnes x 2 lignes, un jour en rose
    gx0, gy0 = x0 + 70 * u, band_bottom + 70 * u
    cell, gap = 85 * u, 25 * u
    for row in range(2):
        for col in range(4):
            cx = gx0 + col * (cell + gap)
            cy = gy0 + row * (cell + gap)
            hot = (row, col) == (1, 2)
            fill = hole if not hot else ((0, 0, 0, 0) if mono else PINK)
            draw.rounded_rectangle((cx, cy, cx + cell, cy + cell), radius=18 * u, fill=fill)


def foreground(mono=False):
    """Avant-plan d'icône adaptative (108 dp, motif dans les 66 dp centraux)."""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w = S * 0.50
    x0 = (S - w) / 2
    h = w * 540 / 560
    y0 = (S - h) / 2 + S * 0.03
    calendar(d, (x0, y0, x0 + w, y0 + h), mono)
    return img


def legacy(round_icon=False):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if round_icon:
        d.ellipse((0, 0, S - 1, S - 1), fill=NAVY)
    else:
        d.rounded_rectangle((0, 0, S - 1, S - 1), radius=S * 0.18, fill=NAVY)
    w = S * 0.56
    x0 = (S - w) / 2
    h = w * 540 / 560
    y0 = (S - h) / 2 + S * 0.035
    calendar(d, (x0, y0, x0 + w, y0 + h))
    return img


def save(img, path, size):
    path.parent.mkdir(parents=True, exist_ok=True)
    img.resize((size, size), Image.LANCZOS).save(path)


DENS = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
fg, mono, sq, rd = foreground(), foreground(True), legacy(), legacy(True)
for name, k in DENS.items():
    save(sq, RES / f"mipmap-{name}/ic_launcher.png", int(48 * k))
    save(rd, RES / f"mipmap-{name}/ic_launcher_round.png", int(48 * k))
    save(fg, RES / f"mipmap-{name}/ic_launcher_foreground.png", int(108 * k))
    save(mono, RES / f"mipmap-{name}/ic_launcher_monochrome.png", int(108 * k))

# écrans de démarrage (Android 11 et moins) : fond bleu marine + calendrier
for p in RES.glob("drawable*/splash.png"):
    w, h = Image.open(p).size
    img = Image.new("RGBA", (w, h), NAVY)
    side = int(min(w, h) * 0.42)
    icon = legacy().resize((side, side), Image.LANCZOS)
    img.alpha_composite(icon, ((w - side) // 2, (h - side) // 2))
    img.convert("RGB").save(p)

# application Windows : icône du programme (.ico multi-tailles), de la fenêtre et de la zone de notification
DESK = Path("desktop")
(DESK / "build").mkdir(parents=True, exist_ok=True)
(DESK / "icons").mkdir(parents=True, exist_ok=True)
ico = sq.resize((256, 256), Image.LANCZOS)
ico.save(DESK / "build/icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
ico.save(DESK / "icons/icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
save(sq, DESK / "icons/icon.png", 256)
save(sq, DESK / "icons/tray.png", 32)

# son des rappels : trois bips à 880 Hz, deux fois
raw = RES / "raw"
raw.mkdir(parents=True, exist_ok=True)
rate = 44100
samples = []
for rep in range(2):
    for b in range(3):
        n = int(rate * 0.25)
        for i in range(n):
            t = i / rate
            env = min(1, t / 0.02) * max(0, 1 - max(0, t - 0.18) / 0.07)
            samples.append(0.55 * env * math.sin(2 * math.pi * 880 * t))
        samples += [0.0] * int(rate * 0.10)
    samples += [0.0] * int(rate * 0.45)
with wave.open(str(raw / "rappel.wav"), "wb") as wf:
    wf.setnchannels(1)
    wf.setsampwidth(2)
    wf.setframerate(rate)
    wf.writeframes(b"".join(struct.pack("<h", int(s * 32767)) for s in samples))
print("Icônes, écrans de démarrage et son générés.")
