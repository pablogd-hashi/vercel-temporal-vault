"""Make vendor-coloured copies of the explainer figures for the blog.

Reads docs/explainers/*.svg (unchanged), writes docs/blog/images/*.svg.
Vendor marks are Simple Icons paths (CC0) on tiles in each vendor's colour.
"""
import re, sys, os

SI = os.path.join(os.path.dirname(__file__), "si")
SRC, OUT = sys.argv[1], sys.argv[2]


def si_path(name):
    s = open(os.path.join(SI, name + ".svg")).read()
    return re.search(r' d="([^"]+)"', s).group(1)


# vendor -> (tile fill, tile stroke, logo fill, simple-icons slug)
V = {
    "vercel":   ("#000000", "#000000", "#FFFFFF", "vercel"),
    "temporal": ("#141414", "#141414", "#FFFFFF", "temporal"),
    "keycloak": ("#4D4D4D", "#4D4D4D", "#33C6E9", "keycloak"),
    "mcp":      ("#000000", "#000000", "#FFFFFF", "modelcontextprotocol"),
    "ollama":   ("#FFFFFF", "#14161A", "#000000", "ollama"),
    "vault":    ("#FFEC6E", "#E6CF3C", "#000000", "vault"),
    "postgres": ("#336791", "#336791", "#FFFFFF", "postgresql"),
}
# tint only: keep the existing icon, recolour tile and icon
TINT = {
    "temporal": ("#141414", "#141414", "#FFFFFF"),
    "vault":    ("#FFEC6E", "#E6CF3C", "#000000"),
    "postgres": ("#336791", "#336791", "#FFFFFF"),
    "mcp":      ("#000000", "#000000", "#FFFFFF"),
}


def group_span(s, gid):
    i = s.index(f'<g id="{gid}">')
    depth, j = 0, i
    for m in re.finditer(r"<g[ >]|</g>", s[i:]):
        depth += 1 if m.group(0) != "</g>" else -1
        if depth == 0:
            j = i + m.end()
            break
    return i, j


def recolour_node(s, gid, vendor, tint=False):
    i, j = group_span(s, gid)
    g = s[i:j]
    # icon tile: the second rect (32x32 or similar) inside the node
    m = re.search(r'<rect x="[^"]+" y="[^"]+" width="(\d+)" height="\1" rx="5" fill="#FFFFFF" stroke="#C9CDD4" stroke-width="1(?:\.2)?"/>', g)
    if not m:
        raise SystemExit(f"no icon tile in {gid}")
    if tint:
        fill, stroke, logo = TINT[vendor]
    else:
        fill, stroke, logo, slug = V[vendor]
    tile = m.group(0).replace('fill="#FFFFFF"', f'fill="{fill}"').replace('stroke="#C9CDD4"', f'stroke="{stroke}"')
    g = g[:m.start()] + tile + g[m.end():]
    im = re.search(r'(<g transform="translate\([^)]+\) scale\([0-9.]+\)">)(.*?)(</g>)', g)
    if tint:
        body = re.sub(r'fill="#14161A"', f'fill="{logo}"', im.group(2))
    else:
        body = f'<path d="{si_path(slug)}" fill="{logo}"/>'
        # Simple Icons fill the full 24 px box; shrink a little to match Flight's padding
        head = im.group(1)
        tx, ty, sc = re.search(r"translate\(([-0-9.]+) ([-0-9.]+)\) scale\(([0-9.]+)\)", head).groups()
        tx, ty, sc = float(tx), float(ty), float(sc)
        k = 0.85
        head = f'<g transform="translate({tx + 12 * sc * (1 - k):.2f} {ty + 12 * sc * (1 - k):.2f}) scale({sc * k:.4f})">'
        g = g[:im.start()] + head + body + "</g>" + g[im.end():]
        return s[:i] + g + s[j:]
    g = g[:im.start()] + im.group(1) + body + im.group(3) + g[im.end():]
    return s[:i] + g + s[j:]


def add_row_logo(s, gid, vendor):
    """Put a 22 px vendor tile before a row label and shift the label right."""
    i, j = group_span(s, gid)
    g = s[i:j]
    m = re.search(r'<tspan x="([0-9.]+)" y="([0-9.]+)">', g)
    x, y = float(m.group(1)), float(m.group(2))
    fill, stroke, logo, slug = V[vendor]
    size, isz = 22, 16
    ty = y - 15.5
    tile = (f'<rect x="{x}" y="{ty}" width="{size}" height="{size}" rx="4" fill="{fill}" stroke="{stroke}" stroke-width="1"/>'
            f'<g transform="translate({x + (size - isz) / 2} {ty + (size - isz) / 2}) scale({isz / 24:.4f})">'
            f'<path d="{si_path(slug)}" fill="{logo}"/></g>')
    g = g.replace(m.group(0), f'<tspan x="{x + size + 8}" y="{y}">', 1)
    g = g.replace("</title>", "</title>" + tile, 1)
    return s[:i] + g + s[j:]


def drop_source_line(s):
    return re.sub(r'<text[^>]*><tspan[^>]*>\.\. · docs/[^<]*</tspan></text>', "", s)


name = os.path.basename(SRC)
s = open(SRC).read()
s = drop_source_line(s)
if name.startswith("01-"):
    for gid, v in [("node-web", "vercel"), ("node-temporal", "temporal"), ("node-kc", "keycloak"),
                   ("node-llm", "ollama"), ("node-mcpi", "mcp"), ("node-mcpr", "mcp"),
                   ("node-vault", "vault"), ("node-pg", "postgres")]:
        s = recolour_node(s, gid, v)
    s = s.replace(">LLM provider</tspan>", ">Model</tspan>", 1)
    s = s.replace(">mock by default</tspan>", ">Ollama or mock</tspan>", 1)
elif name.startswith("02-"):
    for gid, v in [("row-kc", "keycloak"), ("row-web", "vercel"), ("row-temporal", "temporal"),
                   ("row-mcpi", "mcp"), ("row-mcpr", "mcp"), ("row-vault", "vault")]:
        s = add_row_logo(s, gid, v)
elif name.startswith("05-"):
    for gid, v in [("col-hist", "temporal"), ("col-signal", "temporal"), ("col-nonretry", "temporal"),
                   ("col-lease", "vault"), ("col-reval", "vault"), ("col-grant", "mcp"),
                   ("col-rorole", "postgres"), ("col-ledger", "postgres")]:
        s = recolour_node(s, gid, v, tint=True)
open(OUT, "w").write(s)
print("wrote", OUT)
