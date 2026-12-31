"""폴더의 앱을 더블클릭으로 열리는 HTML 파일 하나로 묶는다: python3 build.py"""
import base64, pathlib
d = pathlib.Path(__file__).parent
t = lambda n: (d / n).read_text('utf-8')
h = t('index.html')
def sub(a, b):
    global h
    assert h.count(a) == 1, a
    h = h.replace(a, b)
icon = 'data:image/png;base64,' + base64.b64encode((d / 'icon-192.png').read_bytes()).decode()
sub('<link rel="manifest" href="manifest.webmanifest">\n', '')
sub('<link rel="icon" href="icon-192.png">', f'<link rel="icon" href="{icon}">')
sub('<link rel="apple-touch-icon" href="icon-192.png">\n', '')
for n in ('maplibre-gl.css', 'style.css'):
    sub(f'<link rel="stylesheet" href="{n}">', f'<style>{t(n)}</style>')
for n in ('maplibre-gl.js', 'app.js'):
    sub(f'<script src="{n}"></script>', '<script>' + t(n).replace('</script', '<\\/script') + '</script>')
(d.parent / '여행핀.html').write_text(h, 'utf-8')
