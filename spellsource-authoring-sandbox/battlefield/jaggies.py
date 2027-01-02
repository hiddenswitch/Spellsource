"""Locate suspicious staircase runs on native-pixel colour boundaries. Never changes the source."""
import argparse
import base64
from collections import defaultdict, Counter
from itertools import groupby
import json
from pathlib import Path
from PIL import Image


def _labels(img, colors, cutoff):
    """Index colours without dithering. Ignore RGB hidden underneath transparent pixels."""
    rgba = img.convert("RGBA")
    mask = rgba.getchannel("A").point(lambda a: 255 if a >= cutoff else 0)
    rgb = Image.new("RGB", img.size)
    rgb.paste(rgba, mask=mask)
    if colors:
        rgb = rgb.quantize(colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
    return [c if a else None for c, a in zip(rgb.getdata(), mask.getdata())]


def _contrast(a, b):
    return 255 if a is None or b is None else (sum(w*abs(x-y) for w, x, y in zip((3,6,1), a, b))+5)//10


def _name(c):
    return "#%02x%02x%02x" % c if c else "alpha"


def _chains(edges):
    # End at a junction, including a diagonal touch of two disconnected islands.
    incident = defaultdict(list)
    for i, (a,b) in enumerate(edges):
        incident[a].append(i)
        incident[b].append(i)
    seen = set()
    for loop in (False, True):
        for i, (a,b) in enumerate(edges):
            if i in seen:
                continue
            if len(incident[a]) == 2:
                if len(incident[b]) == 2 and not loop:
                    continue
                a = b
            line = [a]
            while i not in seen:
                seen.add(i)
                p,q = edges[i]
                a = q if a == p else p
                line.append(a)
                links = incident[a]
                if len(links) != 2:
                    break
                i = links[1] if links[0] == i else links[0]
            yield line


def _suspects(points):
    steps = [(q[0]-p[0],q[1]-p[1]) for p,q in zip(points,points[1:])]
    runs = []
    for d, group in groupby(enumerate(steps),key=lambda pair:pair[1]):
        runs.append((d,[i for i,_ in group]))
    # At a one-pixel bump the two short perpendicular steps undo one another.
    for i in range(2,len(runs)-2):
        a,b,c,d,e = runs[i-2:i+3]
        if (a[0] == c[0] == e[0] and b[0] != d[0] and min(len(a[1]),len(e[1])) >= 2
                and len(b[1]) == len(c[1]) == len(d[1]) == 1):
            yield "notch", [len(r[1]) for r in (a,b,c,d,e)], c[1]
    # Inspect both shallow and steep lines. Split at corners and sign changes.
    # The end runs of a staircase can legitimately be clipped.
    for offset in (0,1):
        group = []
        for i in range(offset,len(runs),2):
            if group and (runs[i][0] != runs[i-2][0] or len(runs[i-1][1]) != 1 or
                          (len(group) > 1 and runs[i-1][0] != runs[i-3][0])):
                yield from _reversals(group)
                group = []
            group.append(runs[i][1])
        yield from _reversals(group)


def _reversals(group):
    merged = [(length, list(rows)) for length, rows in groupby(group[1:-1], key=len)]
    for a,b,c in zip(merged,merged[1:],merged[2:]):
        x,y,z = a[0],b[0],c[0]
        if (y-x)*(y-z) <= 0 or (x == z and abs(y-x) == 1):
            continue
        yield "reversal", [x,y,z], [i for row in b[1] for i in row]


def scan(path, *, colors=32, contrast=24, alpha=128):
    """Report both sides of every suspect edge. Coordinates are zero-based from the top left."""
    if (colors != 0 and not 2 <= colors <= 256) or not 1 <= alpha <= 255 or not 0 <= contrast <= 255:
        raise ValueError("colors must be 0 or 2..256, alpha 1..255, contrast 0..255")
    with Image.open(path) as img:
        w,h = img.size
        if w*h > 1024*1024:
            raise ValueError("Inspect the native image, or use a crop of at most 1 megapixel")
        labels = _labels(img,colors,alpha)
    pairs = defaultdict(list)
    for y in range(h):
        for x in range(w):
            i = x+y*w
            a = labels[i]
            for j, start, end in ((i+1,(x+1,y),(x+1,y+1)),(i+w,(x,y+1),(x+1,y+1))):
                if (start[0] == x+1 and x+1 == w) or j >= len(labels):
                    continue
                b = labels[j]
                if a == b or _contrast(a,b) < contrast:
                    continue
                pair = (a,b) if (a or ()) < (b or ()) else (b,a)
                pairs[pair].append((start,end))
    findings = []
    for (a,b), edges in pairs.items():
        for line in _chains(edges):
            for kind, lengths, indices in _suspects(line):
                pixels = set()
                for i in indices:
                    p,q = line[i:i+2]
                    x,y = min(p[0],q[0]),min(p[1],q[1])
                    pixels.update(((x,y), (x-int(p[0]==q[0]),y-int(p[1]==q[1]))))
                area = sorted(pixels,key=lambda pair:(pair[1],pair[0]))
                findings.append(dict(x=area[0][0],y=area[0][1],kind=kind,lengths=lengths,
                                     pair=[_name(a),_name(b)],contrast=_contrast(a,b),pixels=area))
    findings.sort(key=lambda r:(r["y"],r["x"],r["kind"],r["pair"]))
    return dict(width=w,height=h,colors=colors,contrast=contrast,alpha=alpha,
                layers={_name(k):n for k,n in Counter(labels).items()},findings=findings)


def report(source, destination, **options):
    """Save an offline, zoomable native-pixel audit beside a machine-readable JSON file."""
    data = scan(source,**options)
    dest = Path(destination)
    if dest.suffix != ".html" or Path(source).suffix.lower() != ".png":
        raise ValueError("Use a source .png and a separate output .html")
    raw = json.dumps(data, separators=(",",":"))
    dest.with_suffix(".json").write_text(raw)
    png = base64.b64encode(Path(source).read_bytes()).decode("ascii")
    dest.write_text(_VIEW.replace("__DATA__",raw).replace("__PNG__",png))
    return len(data["findings"])


_VIEW = """<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Spellsource · Edge inspection</title>
<style>
*{box-sizing:border-box}body{color:#e7e6fa;background:#13111f;font:15px/1.5 system-ui;margin:auto;padding:22px;max-width:1660px}
h1{font-size:24px;margin:0}p{color:#c1c1d8;margin:7px 0 15px}header,nav{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
main{display:grid;grid-template-columns:minmax(0,1fr) 295px;gap:16px;margin-top:14px}section,aside{overflow:auto;max-height:73vh;border:1px solid #423b5b;border-radius:6px;background:#211d30}
figure{margin:0;position:relative}img,svg{width:100%;height:100%;display:block;image-rendering:pixelated}svg{position:absolute;inset:0}
button,select{font:inherit;color:inherit;background:#292538;border:1px solid #504564;border-radius:4px;padding:6px 10px;cursor:pointer}aside button{border:0;border-bottom:1px solid #413957;border-radius:0;width:100%;text-align:left;font:14px/1.7 monospace}
button:hover,button.picked{background:#49405e}small{color:#bbb4cf}b{font-weight:600;color:#69f9e7}.notch{color:#ffca67}input{accent-color:#68ebde}
@media(max-width:760px){main{display:block}aside{max-height:34vh}body{padding:12px}}
</style>
<header><h1>Edge inspection</h1><b id=total></b></header>
<p>Inspect the two colours at each flagged step. Select a row to isolate its pixels. Coordinates start at the top left. A mark may be intentional.</p>
<nav><label><input type=checkbox id=marks checked> Show pixels</label><label>Zoom <select id=zoom></select></label><select id=filter aria-label="Boundary colours"></select><button id=reset>Show all</button></nav>
<main><section><figure><img alt="Unaltered source" src="data:image/png;base64,__PNG__"><svg></svg></figure></section><aside></aside></main>
<p><b>Mint</b> marks an irregular staircase. <b class=notch>Amber</b> marks a one-pixel bump or notch. No source pixels have been changed.</p>
<script>
const data=__DATA__, q=s=>document.querySelector(s), svg=q('svg'), list=q('aside'), fig=q('figure'), zoom=q('#zoom'), filter=q('#filter'), marks=q('#marks');
const key=f=>f.pair.join(' / '), fs=data.findings;
svg.setAttribute('viewBox','0 0 '+data.width+' '+data.height);
for (const z of [1,2,3,4,5,6,8,10,12,16,24,32]) zoom.add(new Option(z+'×',z));
filter.add(new Option('All colour pairs',''));
for(const pair of [...new Set(fs.map(key))].sort())filter.add(new Option(pair,pair));
const resize=()=>{fig.style.width=data.width*zoom.value+'px';fig.style.height=data.height*zoom.value+'px'};
zoom.value=String(Math.min(6,Math.max(1,Math.floor(q('section').clientWidth/data.width))));zoom.onchange=resize;resize();
function draw(rows){svg.innerHTML=rows.flatMap(f=>f.pixels.map(([x,y])=>'<rect fill-opacity=".32" stroke-width=".22" stroke="'+(f.kind=='notch'?'#ffca67':'#69f9e7')+'" fill="'+(f.kind=='notch'?'#ffca67':'#69f9e7')+'" x="'+x+'" y="'+y+'" width="1" height="1"/>')).join('')}
function refresh(){const rows=fs.filter(f=>!filter.value||key(f)==filter.value);q('#total').textContent=data.width+' × '+data.height+' px · '+rows.length+' candidates';list.replaceChildren();draw(rows);
for(const f of rows){const b=document.createElement('button');b.innerHTML='<b class="'+f.kind+'">'+f.x+', '+f.y+' · '+f.kind+'</b>  '+f.lengths.join('–')+'<br><small>'+key(f)+'</small>';
b.onclick=()=>{list.querySelector('.picked')?.classList.remove('picked');b.classList.add('picked');draw([f]);svg.querySelector('rect').scrollIntoView({block:'center',inline:'center'})};list.append(b)}}
marks.onchange=()=>svg.style.visibility=marks.checked?'visible':'hidden';filter.onchange=refresh;q('#reset').onclick=()=>{filter.value='';marks.checked=true;marks.onchange();refresh()};refresh();
</script></html>"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("report")
    parser.add_argument("--colors",type=int,default=32)
    parser.add_argument("--contrast",type=int,default=24)
    args = parser.parse_args()
    print(report(args.source,args.report,colors=args.colors,contrast=args.contrast), "candidate regions")
