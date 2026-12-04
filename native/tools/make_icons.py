import base64, re, os
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
js = open(os.path.join(ROOT, 'api', 'icon.js')).read()
m = re.search(r'"([A-Za-z0-9+/=]{5000,})"', js)
data = base64.b64decode(m.group(1))
src_path = os.path.join(ROOT, 'native', 'tools', 'icon512.png')
open(src_path, 'wb').write(data)
src = Image.open(src_path).convert('RGBA')
res = os.path.join(ROOT, 'native', 'android', 'app', 'src', 'main', 'res')
dens = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
for name, scale in dens.items():
    d = os.path.join(res, f'mipmap-{name}')
    os.makedirs(d, exist_ok=True)
    src.resize((int(48*scale), int(48*scale)), Image.LANCZOS).save(os.path.join(d, 'ic_launcher.png'))
    src.resize((int(48*scale), int(48*scale)), Image.LANCZOS).save(os.path.join(d, 'ic_launcher_round.png'))
    S = int(108*scale)
    canvas = Image.new('RGBA', (S, S), (255, 255, 255, 255))
    art = src.resize((int(S*0.66), int(S*0.66)), Image.LANCZOS)
    canvas.paste(art, ((S-art.width)//2, (S-art.height)//2), art)
    canvas.save(os.path.join(d, 'ic_launcher_foreground.png'))
print('icons generated')

# Splash image referenced by styles.xml (@drawable/splash) — the PNGs are not
# committed, so generate one: white canvas with the icon centered.
drawable_dir = os.path.join(res, 'drawable')
os.makedirs(drawable_dir, exist_ok=True)
S = 1080
canvas = Image.new('RGBA', (S, S), (255, 255, 255, 255))
art = src.resize((int(S*0.42), int(S*0.42)), Image.LANCZOS)
canvas.paste(art, ((S-art.width)//2, (S-art.height)//2), art)
canvas.save(os.path.join(drawable_dir, 'splash.png'))
print('splash generated')
