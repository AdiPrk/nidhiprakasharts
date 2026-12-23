"""Builds the site into site/.

    python build.py            build once
    python build.py --serve    build, then preview at http://localhost:8000
"""
import datetime
import hashlib
import html
import json
import os
import re
import shutil
import sys
import time
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "site")
SITE_URL = "https://www.nidhiprakasharts.com"
DEFAULT_IMAGE = "/assets/images/share.jpg"
DOMAIN = "www.nidhiprakasharts.com"
BASE = os.environ.get("BASE_PATH", "").strip("/")
BASE = "/" + BASE if BASE else ""

FORM_ENDPOINT = "https://api.web3forms.com/submit"
FORM_ACCESS_KEY = "c6c09173-50be-4e0e-91e2-600a16231399"  # public by design; restrict it to the domain in the Web3Forms dashboard

BOOKS_URL = "https://www.amazon.com/stores/author/B0982RRRKH?tag=nidhiprakasha-20"

EXTRA_REDIRECTS = [
    ("/mandala-world-vol1", BOOKS_URL),
    ("/my-artwork/my-tangles/hearts-up-down", "/blog/hearts-up-and-down-tangle/"),
    ("/my-artwork/my-tangles/heart-flare", "/blog/heart-flare-tangle/"),
    ("/my-artwork/my-tangles/kinari1", "/blog/kinari-1-border-frame-tangle/"),
    ("/my-artwork/my-tangles/kinari2", "/blog/kinari-2-hourglass-border-frame-tangle/"),
    ("/my-artwork/my-tangles", "/blog/category/zentangle/"),
    ("/blog-details/*", "/blog/"),
    ("/class-details/*", "/#art-classes"),
]
BLOG_CATEGORIES = [
    ("Mandala", "mandala", "1"), ("Zendala", "zendala", "2"), ("Zentangle", "zentangle", "3"),
    ("Drawing skills", "drawing-skills", "4"), ("Graphite Art", "graphite-art", "5"),
    ("Zen art", "zen-art", "6"), ("Sacred Geometry", "sacred-geometry", "10"),
]


def _split_flow(s):
    items, cur, quote = [], "", None
    for ch in s:
        if quote:
            cur += ch
            if ch == quote and not (quote == '"' and cur.endswith('\\"') and not cur.endswith('\\\\"')):
                quote = None
        elif ch in "\"'":
            quote, cur = ch, cur + ch
        elif ch == ",":
            items.append(cur)
            cur = ""
        else:
            cur += ch
    if cur.strip():
        items.append(cur)
    return [_scalar(x) for x in items if x.strip()]


def _scalar(s):
    s = s.strip()
    if s.startswith('"'):
        try:
            return json.loads(s)
        except ValueError:
            return s[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    if s.startswith("'"):
        return s[1:-1].replace("''", "'")
    if s.startswith("["):
        return _split_flow(s[1:s.rindex("]")] if "]" in s else s[1:])
    s = re.sub(r"\s+#.*$", "", s)
    if s in ("", "~", "null", "Null", "NULL"):
        return None
    if s in ("true", "True", "TRUE", "yes", "Yes"):
        return True
    if s in ("false", "False", "FALSE", "no", "No"):
        return False
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    return s


def mini_yaml(src):
    meta, lines, i = {}, src.split("\n"), 0
    while i < len(lines):
        m = re.match(r"([A-Za-z_][\w-]*)\s*:(?:\s+(.*)|\s*)$", lines[i])
        i += 1
        if not m:
            continue
        key, rest = m.group(1), (m.group(2) or "").strip()
        more = []
        while i < len(lines) and (lines[i][:1] in (" ", "\t") or lines[i].startswith("- ") or lines[i] == "-" or
                                  (not lines[i].strip() and i + 1 < len(lines) and lines[i + 1][:1] in (" ", "\t"))):
            more.append(lines[i])
            i += 1
        if rest[:1] in ("|", ">"):
            ind = min((len(x) - len(x.lstrip()) for x in more if x.strip()), default=0)
            block = [x[ind:] for x in more]
            if rest[0] == "|":
                val = "\n".join(block)
            else:
                val = re.sub(r"(?<!\n)\n(?!\n)", " ", "\n".join(block))
                val = re.sub(r"\n\n", "\n", val)
            if "+" in rest:
                meta[key] = val + "\n"
            else:
                val = val.rstrip("\n")
                meta[key] = val if "-" in rest or not val else val + "\n"
        elif not rest and more and more[0].lstrip().startswith("-"):
            meta[key] = [_scalar(x.lstrip()[1:]) for x in more if x.lstrip().startswith("-")]
        else:
            meta[key] = _scalar(" ".join([rest] + [x.strip() for x in more if x.strip()]))
    return meta


try:
    import yaml

    def load_yaml(src):
        return yaml.safe_load(src) or {}
except ImportError:
    load_yaml = mini_yaml


def parse(path):
    text = open(path, encoding="utf-8").read()
    meta, body = {}, text
    m = re.match(r"---[ \t]*\n(.*?)^---[ \t]*$\n?", text, re.S | re.M)
    if m:
        meta = load_yaml(m.group(1)) or {}
        body = text[m.end():]
    for key, val in list(meta.items()):
        if isinstance(val, (datetime.date, datetime.datetime)):
            meta[key] = val.isoformat()[:10]
        elif val is None:
            meta[key] = ""
    for key in ("redirect_from", "categories"):
        val = meta.get(key) or []
        if isinstance(val, str):
            val = val.split(",")
        meta[key] = [str(x).strip() for x in val if x and str(x).strip()]
    draft = meta.get("draft", False)
    meta["draft"] = draft is True or str(draft).lower() in ("yes", "true")
    return meta, body


def load_dir(sub, ext=".html"):
    d = os.path.join(ROOT, "content", sub)
    return [os.path.join(d, f) for f in sorted(os.listdir(d)) if f.endswith(ext)]


def esc(s):
    return html.escape(str(s) if s is not None else "", quote=True)


def slugify(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


TEMPLATE = open(os.path.join(ROOT, "templates", "base.html"), encoding="utf-8").read()
GALLERIES = []
for f in load_dir("gallery", ".json"):
    g = json.load(open(f, encoding="utf-8"))
    g["slug"] = slugify(os.path.splitext(os.path.basename(f))[0])
    g["title"] = g.get("title") or g["slug"].replace("-", " ").title()
    g["description"] = g.get("description") or ""
    intro = g.get("intro") or []
    g["intro"] = [p.strip() for p in (intro.split("\n\n") if isinstance(intro, str) else intro) if p and p.strip()]
    g["redirect_from"] = [x for x in (g.get("redirect_from") or []) if x]
    g["items"] = [{k: (v if v is not None else "") for k, v in it.items()}
                  for it in (g.get("items") or []) if isinstance(it, dict) and it.get("image")]
    try:
        g["order"] = int(g.get("order") or 99)
    except (TypeError, ValueError):
        g["order"] = 99
    GALLERIES.append(g)
GALLERIES.sort(key=lambda g: (g["order"], g["title"]))

ARTWORK_MENU = "\n".join(
    f'\t\t\t\t\t\t<li><a class="dropdown-item" href="/my-artwork/{g["slug"]}/">{esc(g["title"])}'
    '</a></li>'
    for g in GALLERIES)

written, redirects, sitemap = set(), [], []
lastmod = {}  # page path -> date, for the sitemap (only posts have a real date)
ASSET_VERSION = hashlib.sha1(b"".join(
    open(os.path.join(ROOT, "static", "assets", p), "rb").read()
    for p in ("css/bootstrap.min.css", "css/site.css", "css/styles.css", "js/site.js", "js/string.js"))).hexdigest()[:8]
STRING_JS = f"/assets/js/string.js?v={ASSET_VERSION}"


def section_of(path):
    if path.startswith("/blog"):
        return "blog"
    if path.startswith("/my-artwork"):
        return "artwork"
    if path.startswith(("/classes", "/skill-based", "/faq")):
        return "classes"
    if path.startswith(("/free-downloads", "/material-list", "/mandala-world", "/youtube")):
        return "resources"
    if path.startswith("/about"):
        return "about"
    if path.startswith("/contact"):
        return "contact"
    return ""


def render(path, title, description, content, image=None, og_type="website", scripts="", head_extra="", in_sitemap=True, noindex=False, string=True):
    active = section_of(path)
    page = TEMPLATE
    values = {
        "title": esc(title),
        "description": esc(description),
        "canonical": SITE_URL + path,
        "og_image": SITE_URL + (image or DEFAULT_IMAGE),
        "og_type": og_type,
        "content": content,
        # js/string.js; `string: false` in front matter turns it off
        "main_attrs": f' data-np-string="{STRING_JS}"' if string else "",
        "scripts": scripts,
        "head_extra": ('\t<meta name="robots" content="noindex">\n' if noindex else "") + head_extra +
            (f'\t<link rel="preload" href="{STRING_JS}" as="script" media="(min-width: 700px)">\n' if string else ""),
        "artwork_menu": ARTWORK_MENU,
        "year": str(datetime.date.today().year),
        "asset_version": ASSET_VERSION,
    }
    for name in ("classes", "artwork", "blog", "resources", "about", "contact"):
        values["nav_" + name] = " active" if active == name else ""
    values["content"] = lazy_images(form_fields(content))
    page = re.sub(r"\{\{(\w+)\}\}", lambda m: values.get(m.group(1), m.group(0)), page)
    leftover = re.findall(r"\{\{\w+\}\}", page)
    if leftover:
        sys.exit(f"{path}: unknown template value {leftover}")
    target = os.path.join(OUT, path.strip("/"), "index.html") if path.endswith("/") else os.path.join(OUT, path.lstrip("/"))
    if target in written:
        sys.exit(f"Two pages want the same address: {path}")
    written.add(target)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    open(target, "w", encoding="utf-8", newline="\n").write(page)
    if in_sitemap:
        sitemap.append(path)


_shapes = {}


def picture_shape(src):
    if Image is None or not src.startswith("/") or src.lower().endswith(".svg"):
        return None
    if src not in _shapes:
        path = os.path.join(OUT, urllib.parse.unquote(src.split("?")[0]).lstrip("/"))
        try:
            with Image.open(path) as im:
                _shapes[src] = im.size
        except OSError:
            _shapes[src] = None
    return _shapes[src]


def shown_at(widest, below=0, gutter=24):
    """A photo's `sizes`: `widest` px, or the screen less a gutter on small ones. webp_copies() makes copies to match."""
    return f'sizes="(max-width: {below or widest + gutter}px) calc(100vw - {gutter}px), {widest}px"'


def size_post_photos(body):
    def one(m):
        zoom, src = m.group(1), m.group(2)
        w, h = picture_shape(src) or (1, 1)
        return m.group(0)[:-1] + " " + shown_at(min(560, 640 * w // h) if zoom else 756) + ">"  # as in site.css
    return re.sub(r'(<a class="np-zoom"[^>]*>)?<img\b[^>]*?\ssrc="(/[^"]+\.jpe?g)"[^>]*(?<!/)>', one, body)


def lazy_images(content, keep=2):
    n = [0]
    def one(m):
        tag = m.group(0)
        n[0] += 1
        if "width=" not in tag and "style=" not in tag:
            src = re.search(r'\ssrc="([^"]+)"', tag)
            shape = picture_shape(src.group(1)) if src else None
            if shape:
                w, h = shape
                size = f' width="{w}" height="{h}"' if "img-fluid" in tag else ""
                auto = "" if "sizes=" in tag else "auto "  # copies round their height, which would nudge the page
                tag = tag[:4] + f'{size} style="--w: {w}; --h: {h}; aspect-ratio: {auto}{w} / {h}"' + tag[4:]
        if n[0] == 1 and "sizes=" in tag and "fetchpriority=" not in tag:  # a post or gallery opens with this one
            return tag[:4] + ' fetchpriority="high"' + tag[4:]
        if n[0] <= keep or "loading=" in tag:
            return tag
        return tag[:4] + ' loading="lazy" decoding="async"' + tag[4:]
    return re.sub(r"<img\b[^>]*>", one, content)


def form_fields(content):
    content = content.replace("{{form_action}}", FORM_ENDPOINT)
    return re.sub(r"\{\{form_hidden:([^}]*)\}\}", lambda m: (
        f'<input type="hidden" name="access_key" value="{esc(FORM_ACCESS_KEY)}">'
        f'<input type="hidden" name="subject" value="{esc(m.group(1))}">'
        f'<input type="hidden" name="from_name" value="nidhiprakasharts.com">'
        f'<input type="hidden" name="redirect" value="{SITE_URL}/thank-you/">'
        f'<input type="checkbox" name="botcheck" class="np-hidden" tabindex="-1" autocomplete="off" aria-hidden="true">'),
        content)


def add_redirects(meta, to):
    for old in meta.get("redirect_from", []):
        redirects.append((old, to))


def playlist_link(p, group, label="", cls="", inner=""):
    """A link that plays a YouTube playlist in the lightbox (or opens it on YouTube without JavaScript)."""
    lid = urllib.parse.quote(p["list"], safe="-_")
    aria = f' aria-label="{esc(label)}"' if label else ""
    return (f'<a class="{cls}" href="https://www.youtube.com/playlist?list={lid}" target="_blank" rel="noopener noreferrer"'
            f' data-fancybox="{group}" data-src="https://www.youtube.com/embed/videoseries?list={lid}"{aria}>{inner}</a>')


def playlist_thumb(p):
    count = f'<span class="np-yt-count">{esc(p["videos"])} videos</span>' if p.get("videos") else ""
    vid = urllib.parse.quote(p.get("video", ""), safe="-_")
    return (f'<span class="np-yt-thumb"><img src="https://i.ytimg.com/vi/{vid}/hqdefault.jpg" alt="" width="480" height="360">'
            f'{count}<span class="np-yt-play" aria-hidden="true"></span></span>')


def playlist_card(m):
    """Turns <yt-playlist list=".." video=".." videos=".." title="..">About it</yt-playlist> into a playlist card.
    Add the word featured inside the tag for the big "Start here" version."""
    p = {k: html.unescape(v) for k, v in re.findall(r'([\w-]+)="([^"]*)"', m.group(1))}
    if not p.get("list") or not p.get("title"):
        sys.exit(f"yt-playlist needs list and title: {m.group(0)[:120]}")
    about = " ".join(m.group(2).split())
    if re.search(r"\bfeatured\b", re.sub(r'"[^"]*"', "", m.group(1))):
        return f"""<div class="np-yt-feature">
	{playlist_link(p, "yt-featured", f"Play the {p['title']} playlist", "np-yt-feature-thumb", playlist_thumb(p))}
	<div class="np-yt-feature-text">
		<p class="np-yt-eyebrow">Start here</p>
		<h2>{esc(p["title"])}</h2>
		<p>{about}</p>
		<div class="np-hero-actions">
			{playlist_link(p, "yt-featured-button", "", "book-a-free-button", "Play the playlist")}
			<a class="np-text-link" href="https://www.youtube.com/playlist?list={urllib.parse.quote(p["list"], safe="-_")}" target="_blank" rel="noopener noreferrer">Open on YouTube</a>
		</div>
	</div>
</div>"""
    inner = (f'{playlist_thumb(p)}<span class="np-yt-card-text"><span class="np-yt-card-title">{esc(p["title"])}</span>'
             f'<span class="np-yt-card-about">{about}</span></span>')
    return playlist_link(p, "yt-" + p["list"], f"Play the {p['title']} playlist", "np-yt-card", inner)


def build_pages():
    for f in load_dir("pages"):
        meta, body = parse(f)
        if meta["draft"]:
            continue
        body = re.sub(r"(?s)<yt-playlist\b([^>]*)>(.*?)</yt-playlist>", playlist_card, body)
        path = meta.get("path") or "/" + os.path.splitext(os.path.basename(f))[0] + "/"
        scripts = "\n".join(re.findall(r"(?s)<script(?![^>]*ld\+json).*?</script>", body))
        body = re.sub(r"(?s)<script(?![^>]*ld\+json).*?</script>", "", body)
        render(path, meta.get("title", "Nidhi Prakash Arts"), meta.get("description", ""), body,
               image=meta.get("image"), scripts=scripts, string=meta.get("string") is not False)
        add_redirects(meta, path)


def load_posts():
    posts = []
    for f in load_dir("blog"):
        meta, body = parse(f)
        if meta["draft"]:
            continue
        name = os.path.splitext(os.path.basename(f))[0]
        slug = slugify(re.sub(r"^\d{4}-\d{2}-\d{2}-", "", name))
        meta["path"] = meta.get("path") or f"/blog/{slug}/"
        meta["title"] = str(meta.get("title") or slug.replace("-", " ").title())
        date = str(meta.get("date") or "")[:10] or name[:10]
        try:
            meta["date_obj"] = datetime.date.fromisoformat(date)
        except ValueError:
            meta["date_obj"] = datetime.date.today()
        meta["date"] = meta["date_obj"].isoformat()
        known = {n for n, _, _ in BLOG_CATEGORIES}
        meta["categories"] = [c for c in meta["categories"] if c in known]
        if not meta.get("image"):
            meta.pop("image", None)
        if not meta.get("excerpt"):
            meta["excerpt"] = excerpt_of(body)
        meta["body"] = tidy_body(body, meta.get("title", ""))
        posts.append(meta)
    posts.sort(key=lambda p: p["date_obj"], reverse=True)
    return posts


def _link_label(url):
    u = url.lower()
    if "youtube.com" in u or "youtu.be" in u:
        return "the playlist on YouTube" if "list=" in u else "watch on YouTube"
    if "amzn.to" in u or "amazon." in u:
        return "see it on Amazon"
    host = re.sub(r"^https?://(www\.)?", "", url).split("/")[0]
    return host or url


SVG_TAGS = {"svg", "path", "circle", "g", "rect", "line", "polyline", "polygon", "ellipse"}
EMPTY_BLOCK = re.compile(r"(?i)<(p|div|h[1-6])>(?:\s|&nbsp;|\xa0|<br\s*/?>|</?(?:b|strong|span|i|em|u)>)*</\1>")


def clean_markup(body):
    """Strips what the old sites left behind: inline fonts and sizes, empty paragraphs, fixed picture sizes."""
    def tag(m):
        t = m.group(0)
        if m.group(1).lower() in SVG_TAGS:
            return t
        t = re.sub(r'\s(?:style="[^"]*"|dir="ltr"|role="presentation"|aria-level="\d+"|color:="")', "", t)
        if m.group(1).lower() == "a" and 'target="_blank"' in t and "rel=" not in t:
            t = t[:-1] + ' rel="noopener noreferrer">'
        if m.group(1).lower() == "iframe" and "loading=" not in t:
            t = t[:-1] + ' loading="lazy">'
        return t
    body = re.sub(r"<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>", tag, body)
    while True:
        cleaner = EMPTY_BLOCK.sub("", body)
        if cleaner == body:
            break
        body = cleaner

    def picture(m):
        t = m.group(0)
        w = re.search(r'\swidth="(\d+)"', t)
        if w and int(w.group(1)) <= 100:  # the small signature at the end of a post
            return t if re.search(r'\balt="[^"]+"', t) else re.sub(r'\salt=""', "", t)[:-1].rstrip("/").rstrip() + ' alt="Nidhi Prakash\'s signature">'
        t = re.sub(r'\s(?:width|height)="\d+"', "", t)
        src = re.search(r'\ssrc="([^"]+)"', t)
        return f'<a class="np-zoom" href="{src.group(1)}" data-fancybox="post">{t}</a>' if src else t
    parts = re.split(r"(?s)(<a\b.*?</a>)", body)
    parts[::2] = [re.sub(r"<img\b[^>]*>", picture, part) for part in parts[::2]]
    return "".join(parts)


def tidy_body(body, title):
    body = clean_markup(body)
    def relabel(m):
        attrs, text = m.group(1), m.group(2)
        plain = html.unescape(re.sub(r"<[^>]+>", "", text)).replace("\xa0", " ").strip()
        bare = re.fullmatch(r"([(\[]?)\s*(https?://\S+?)\s*([)\]]?)", plain)
        if bare:
            href = re.search(r'href="([^"]+)"', attrs)
            label = _link_label(html.unescape(href.group(1)) if href else bare.group(2))
            return f"{bare.group(1)}<a{attrs}>{label}</a>{bare.group(3)}"
        return m.group(0)
    body = re.sub(r"<a(\s[^>]*)>(.*?)</a>", relabel, body, flags=re.S)
    n = [0]
    def alt(m):
        tag = m.group(0)
        if re.search(r'\balt="[^"]+"', tag):
            return tag
        n[0] += 1
        label = esc(f"{title}, picture {n[0]}")
        tag = re.sub(r'\salt=""', "", tag)
        return tag[:-1].rstrip("/").rstrip() + f' alt="{label}">'
    return re.sub(r"<img\b[^>]*>", alt, body)


def excerpt_of(body, length=170):
    text = re.sub(r"(?s)<(script|style)\b.*?</\1>", " ", body)
    text = re.sub(r"(?i)</?(p|div|br|li|ul|ol|h[1-6]|img|figure|blockquote|tr|td|hr)\b[^>]*>", " ", text)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= length:
        return text
    return text[:length].rsplit(" ", 1)[0].rstrip(",;:-") + "…"


def nice_date(d):
    return d.strftime("%b %d, %Y")


def blog_categories(posts, active_cat=""):
    used = {c for p in posts for c in p["categories"]}
    on = ' class="active"'
    links = [f'<a href="/blog/"{on if not active_cat else ""}>All posts</a>'] + [
        f'<a href="/blog/category/{slug}/"{on if active_cat == slug else ""}>{esc(name)}</a>'
        for name, slug, _ in BLOG_CATEGORIES if name in used]
    return '<nav class="np-blog-cats" aria-label="Blog categories">' + "".join(links) + "</nav>"


def post_meta(p):
    cats = "".join(f'<a href="/blog/category/{slugify(c)}/">{esc(c)}</a>' for c in p["categories"])
    return f'<p class="np-post-meta"><time datetime="{p["date"]}">{nice_date(p["date_obj"])}</time><span class="np-post-tags">{cats}</span></p>'


def post_card(p):
    return f"""			<article class="np-post-row">
				<a class="np-post-thumb" href="{p["path"]}" tabindex="-1" aria-hidden="true"><img src="{esc(p.get("image", DEFAULT_IMAGE))}" alt="" {shown_at(280, 767)}></a>
				<div>
					{post_meta(p)}
					<h2 class="np-post-title"><a href="{p["path"]}">{esc(p["title"])}</a></h2>
					<p class="np-post-excerpt">{esc(p.get("excerpt", ""))}</p>
					<a class="np-text-link" href="{p["path"]}">Continue reading</a>
				</div>
			</article>"""


def blog_list(posts, all_posts, path, title, heading, intro, active_cat="", description=""):
    cards = "\n".join(post_card(p) for p in posts)
    content = f"""<section class="np-blog">
	<div class="container np-blog-wrap">
		<header class="np-blog-head">
			<h1>{esc(heading)}</h1>
			<p>{esc(intro)}</p>
			{blog_categories(all_posts, active_cat)}
		</header>
		<div class="np-post-list">
{cards}
		</div>
	</div>
</section>"""
    render(path, f"{title} | Nidhi Prakash Arts",
           description or "Tips, techniques and step-outs for Zentangle, mandala, zendala and drawing from Certified Zentangle Teacher Nidhi Prakash.",
           content)


def related_posts(p, posts, n=3):
    first = re.split(r"[\s\-:']+", p["title"].strip("' "))[0].lower()
    def score(q):
        same_series = re.split(r"[\s\-:']+", q["title"].strip("' "))[0].lower() == first and len(first) > 3
        shared = len(set(q["categories"]) & set(p["categories"]))
        days = abs((q["date_obj"] - p["date_obj"]).days)
        return (-int(same_series), -shared, days)
    return sorted((q for q in posts if q is not p), key=score)[:n]


def build_blog():
    posts = load_posts()
    blog_list(posts, posts, "/blog/", "Blog: Zentangle, Mandala and Drawing Tips",
              "Blog", "Zentangle patterns, mandalas and notes from the classroom, by Nidhi Prakash, Certified Zentangle Teacher.")
    for name, slug, old_id in BLOG_CATEGORIES:
        in_cat = [p for p in posts if name in p["categories"]]
        if in_cat:
            blog_list(in_cat, posts, f"/blog/category/{slug}/", f"{name} Blog Posts",
                      name, f"Posts about {name.lower() if name != 'Zentangle' else name}.", slug,
                      description=f"{name} posts by Nidhi Prakash, Certified Zentangle Teacher: "
                                  + ", ".join(p["title"].strip("'") for p in in_cat[:3])
                                  + (" and more." if len(in_cat) > 3 else "."))
        redirects.append((f"/blog/{old_id}", f"/blog/category/{slug}/" if in_cat else "/blog/"))
    for p in posts:
        more = related_posts(p, posts)
        more_html = "".join(
            f'<li><a href="{q["path"]}">{esc(q["title"])}</a><time datetime="{q["date"]}">{nice_date(q["date_obj"])}</time></li>'
            for q in more)
        content = f"""<article class="np-post">
	<div class="container np-post-wrap">
		<a class="np-back" href="/blog/">All posts</a>
		<header class="np-post-head">
			{post_meta(p)}
			<h1 class="np-post-h1">{esc(p["title"])}</h1>
		</header>
		<div class="np-post-body">
{size_post_photos(p["body"])}
		</div>
		<aside class="np-author">
			<img src="/assets/images/media/user-profile.jpg" alt="" width="64" height="64" loading="lazy">
			<p><strong>Written by Nidhi Prakash</strong>, Certified Zentangle Teacher and therapeutic arts coach. She teaches drawing, Zentangle and mandala <a href="/#art-classes">classes live online</a>. <a href="/about/">More about Nidhi</a></p>
		</aside>
		<aside class="np-more">
			<h2>More from the blog</h2>
			<ul>{more_html}</ul>
		</aside>
	</div>
</article>"""
        ld = json.dumps({
            "@context": "https://schema.org", "@type": "BlogPosting", "headline": p["title"],
            "datePublished": p["date"], "author": {"@type": "Person", "name": "Nidhi Prakash"},
            "image": SITE_URL + p.get("image", DEFAULT_IMAGE), "url": SITE_URL + p["path"],
        })
        render(p["path"], f'{p["title"]} | Nidhi Prakash Arts', p.get("excerpt", ""), content,
               image=p.get("image"), og_type="article",
               head_extra=f'\t<script type="application/ld+json">{ld}</script>')
        add_redirects(p, p["path"])
        lastmod[p["path"]] = p["date"]
    return posts


try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None

MAX_SIDE = 2000
THUMB_WIDTH = 720
PHOTO_EXT = (".jpg", ".jpeg", ".png", ".webp")


def site_file(url):
    return os.path.join(OUT, *urllib.parse.unquote(url.split("?")[0]).lstrip("/").split("/"))


PHOTO_CACHE = os.path.join(ROOT, ".photo-cache")
SHRINK_JPEG_OVER = 300_000
JPEG_BYTES_PER_PIXEL = 0.45  # well-saved photos are about 0.1 to 0.3; more than this means badly compressed
SHRINK_JPEG_FROM = 60_000
SHRINK_PNG_OVER = 800_000
PNG_SIDE = 1400


def _shrunk(path, top, rel=""):
    size = os.path.getsize(path)
    with Image.open(path) as im:
        fmt = im.format
        limit = MAX_SIDE if top == "images" else 1600
        if rel.startswith("uploads/sliders/"):
            limit = 960
        if rel.startswith("images/blog/"):
            limit = 1600
        heavy = size > SHRINK_JPEG_OVER or size > JPEG_BYTES_PER_PIXEL * im.size[0] * im.size[1]
        if fmt == "JPEG" and (max(im.size) > limit or heavy):
            im = ImageOps.exif_transpose(im)
            im.thumbnail((limit, limit), Image.LANCZOS)
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            tmp = path + ".tmp"
            im.save(tmp, "JPEG", quality=82, optimize=True, progressive=True)
        elif fmt == "PNG" and (max(im.size) > min(limit, PNG_SIDE) or size > SHRINK_PNG_OVER):
            im = ImageOps.exif_transpose(im)
            side = min(limit, PNG_SIDE)
            if rel.startswith("uploads/blogs/"):
                side = min(side, 1000)
            im.thumbnail((side, side), Image.LANCZOS)
            tmp = path + ".tmp"
            im.save(tmp, "PNG", optimize=True)
            if os.path.getsize(tmp) > SHRINK_PNG_OVER // 2 and im.mode in ("RGB", "RGBA"):
                im.quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG).save(tmp, "PNG", optimize=True)
        else:
            return False
    if os.path.getsize(tmp) < size:
        os.replace(tmp, path)
        return True
    os.remove(tmp)
    return False


def shrink_large_photos():
    if Image is None:
        return
    count = 0
    used = set()
    os.makedirs(PHOTO_CACHE, exist_ok=True)
    for top in ("uploads", "images", "assets/images"):
        for dirpath, _, files in os.walk(os.path.join(OUT, top)):
            for name in files:
                if not name.lower().endswith(PHOTO_EXT):
                    continue
                path = os.path.join(dirpath, name)
                rel = os.path.relpath(path, OUT).replace(os.sep, "/")
                st = os.stat(path)
                key = hashlib.sha1(f"{rel}|{st.st_size}|{int(st.st_mtime)}|v6".encode()).hexdigest()
                cached = os.path.join(PHOTO_CACHE, key + os.path.splitext(name)[1].lower())
                unchanged = os.path.join(PHOTO_CACHE, key + ".same")
                used.update((os.path.basename(cached), os.path.basename(unchanged)))
                if os.path.exists(cached):
                    shutil.copyfile(cached, path)
                    continue
                if os.path.exists(unchanged):
                    continue
                if st.st_size < SHRINK_JPEG_FROM and not name.lower().endswith(".png") and not rel.startswith("uploads/sliders/"):
                    continue
                try:
                    if _shrunk(path, top, rel):
                        count += 1
                        shutil.copyfile(path, cached)
                    else:
                        open(unchanged, "w").close()
                except OSError as e:
                    print(f"Note: couldn't read picture {path}: {e}")
    for name in os.listdir(PHOTO_CACHE):
        if name not in used:
            os.remove(os.path.join(PHOTO_CACHE, name))
    if count:
        print(f"{count} large photos made lighter")


WEBP_CACHE = os.path.join(ROOT, ".webp-cache")
COPY_WIDTHS = (400, 560, 740, 1120)  # 1120 is 560 on a 2x screen


def webp_copies():
    """PNGs get a lossless WebP copy. Photos that say how wide they're shown (`sizes`) get smaller
    copies too, and the original stays the choice for sharp screens that can use all of it."""
    if Image is None:
        return
    try:
        from PIL import features
        if not features.check("webp"):
            return
    except ImportError:
        return
    os.makedirs(WEBP_CACHE, exist_ok=True)
    made, used = {}, set()

    def webp(src, width=None):
        if (src, width) in made:
            return made[src, width]
        made[src, width] = None
        path = site_file(src)
        if not os.path.isfile(path):
            return None
        data = open(path, "rb").read()
        key = hashlib.sha1(data + (f"|webp-{width}-v1" if width else "|webp-lossless-v1").encode()).hexdigest()
        cached, skip = os.path.join(WEBP_CACHE, key + ".webp"), os.path.join(WEBP_CACHE, key + ".none")
        used.update((os.path.basename(cached), os.path.basename(skip)))
        if not os.path.exists(cached) and not os.path.exists(skip):
            try:
                with Image.open(path) as im:
                    im.load()
                    profile = im.info.get("icc_profile", b"") if width and im.mode == "RGB" else b""
                    if width:
                        im = ImageOps.exif_transpose(im)
                    if im.mode not in ("RGB", "RGBA"):
                        im = im.convert("RGBA" if "transparency" in im.info or im.mode in ("LA", "PA") else "RGB")
                    if width:
                        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
                        im.save(cached, "WEBP", quality=90, method=6, icc_profile=profile)
                    else:
                        im.save(cached, "WEBP", lossless=True, quality=100, method=6, exact=True)
                if os.path.getsize(cached) > len(data) * 0.9:
                    os.remove(cached)
                    open(skip, "w").close()
            except OSError as e:
                print(f"Note: couldn't make a WebP copy of {src}: {e}")
                return None
        if not os.path.exists(cached):
            return None
        out = os.path.splitext(src)[0] + (f"-{width}.webp" if width else ".webp")
        shutil.copyfile(cached, site_file(out))
        made[src, width] = out
        return out

    def picture(m):
        tag = m.group(0)
        w = webp(m.group(1))
        return f'<picture><source srcset="{w}" type="image/webp">{tag}</picture>' if w else tag

    def photo(m):
        tag, src, sizes = m.group(1) + m.group(4), m.group(2), m.group(3)
        full = (picture_shape(src) or (0, 0))[0]
        copies = [(webp(src, w), w) for w in COPY_WIDTHS if w < full * 0.9]
        copies = [f"{url} {w}w" for url, w in copies if url]
        if not copies:
            return tag
        # the JPEG is only listed for browsers that read WebP, and they read JPEG as well
        return f'<picture><source srcset="{", ".join(copies)}, {src} {full}w" {sizes} type="image/webp">{tag}</picture>'

    for dirpath, _, files in os.walk(OUT):
        for name in files:
            if not name.endswith(".html"):
                continue
            path = os.path.join(dirpath, name)
            t = open(path, encoding="utf-8").read()
            new = re.sub(r'(<img\b[^>]*?\ssrc="(/[^"?#]+\.jpe?g)"[^>]*?) (sizes="[^"]+")([^>]*>)', photo, t)
            new = re.sub(r'<img\b[^>]*?\ssrc="(/[^"?#]+\.png)"[^>]*>', picture, new)
            if new != t:
                open(path, "w", encoding="utf-8", newline="\n").write(new)
    for name in os.listdir(WEBP_CACHE):
        if name not in used:
            os.remove(os.path.join(WEBP_CACHE, name))
    print(f"{sum(1 for out in made.values() if out)} WebP copies of pictures")


def thumb_for(item):
    image = item["image"]
    thumb = item.get("thumb") or ""
    if not thumb or not os.path.exists(site_file(thumb)):
        folder, name = image.rsplit("/", 1)
        thumb = f"{folder}/thumb/{name}"
        if not os.path.exists(site_file(thumb)):
            thumb = image
            if Image is not None and os.path.exists(site_file(image)):
                try:
                    with Image.open(site_file(image)) as im:
                        fmt = im.format
                        im = ImageOps.exif_transpose(im)
                        im.thumbnail((THUMB_WIDTH, THUMB_WIDTH * 3), Image.LANCZOS)
                        if fmt == "JPEG" and im.mode not in ("RGB", "L"):
                            im = im.convert("RGB")
                        thumb = f"{folder}/thumb/{name}"
                        os.makedirs(os.path.dirname(site_file(thumb)), exist_ok=True)
                        im.save(site_file(thumb), fmt, **({"quality": 85} if fmt == "JPEG" else {}))
                except OSError as e:
                    print(f"Note: couldn't make a thumbnail for {image}: {e}")
    item["thumb"] = thumb
    if not (item.get("width") and item.get("height")) and Image is not None and os.path.exists(site_file(thumb)):
        try:
            with Image.open(site_file(thumb)) as im:
                item["width"], item["height"] = ImageOps.exif_transpose(im).size
        except OSError:
            pass


def tabs(active):
    on = ' class="active"'
    links = [f'<a href="/my-artwork/"{on if not active else ""}>All</a>'] + [
        f'<a href="/my-artwork/{g["slug"]}/"{on if g["slug"] == active else ""}>{esc(g["title"])}</a>'
        for g in GALLERIES]
    return '<nav class="np-tabs" aria-label="Artwork categories">' + "".join(links) + "</nav>"


GALLERY_CLASS = {
    "zentangle": ("/classes/zen-art/", "Zen Art classes"),
    "zendala": ("/classes/zen-art/", "Zen Art classes"),
    "mandala": ("/classes/zen-art/", "Zen Art classes"),
    "inktober2020": ("/classes/zen-art/", "Zen Art classes"),
    "graphite-charcoal": ("/classes/artistic-horizons/", "Artistic Horizons classes"),
    "colored-pencil": ("/classes/artistic-horizons/", "Artistic Horizons classes"),
    "acrylic": ("/classes/acrylic-adventure/", "Acrylic Adventure classes"),
}


def learn_line(slug):
    href, name = GALLERY_CLASS.get(slug, ("/#art-classes", "live online classes"))
    verb = "paint" if slug == "acrylic" else "draw"
    return f'<p class="np-learn">Like to learn to {verb} like this? Nidhi teaches it in her <a href="{href}">{name}</a>, live online.</p>'


def build_galleries():
    cards = []
    for g in GALLERIES:
        figs = []
        for i, it in enumerate(g["items"], 1):
            thumb_for(it)
            title, cap, video = it.get("title", ""), it.get("caption", ""), it.get("video", "")
            size = (f' width="{it["width"]}" height="{it["height"]}" style="aspect-ratio: {it["width"]} / {it["height"]}"'
                    if it.get("width") and it.get("height") else "")
            alt = title or f'{g["title"]} artwork by Nidhi Prakash, {i}'
            lightbox_caption = " - ".join(filter(None, [title, cap]))
            text = ""
            if title or cap or video:
                text = "<figcaption>" + (f"<strong>{esc(title)}</strong>" if title else "") + (esc(cap) if cap else "") + (
                    f'<a class="np-video" href="{esc(video)}" target="_blank" rel="noopener noreferrer">Watch the video</a>' if video else "") + "</figcaption>"
            figs.append(f'\t\t\t<figure><a href="{esc(it["image"])}" data-fancybox="{g["slug"]}" data-caption="{esc(lightbox_caption)}">'
                        f'<img src="{esc(it["thumb"])}"{size} alt="{esc(alt)}" {shown_at(356, 575, 44)}></a>{text}</figure>')
        intro = "".join(f"<p>{esc(p)}</p>" for p in g.get("intro", []))
        lead = esc(g.get("description", ""))
        content = f"""<section class="np-page">
	<div class="container">
		<div class="title-heading-section">
			<h1 class="heading-title-h2">{esc(g["title"])}</h1>
			{f'<p class="np-lead">{lead}</p>' if lead else ""}
		</div>
		{tabs(g["slug"])}
		{f'<div class="np-prose mb-5">{intro}</div>' if intro else ""}
		<div class="np-gallery np-masonry">
{chr(10).join(figs)}
		</div>
		{learn_line(g["slug"])}
	</div>
</section>"""
        path = f'/my-artwork/{g["slug"]}/'
        try:
            cover_no = min(max(int(g.get("cover") or 1), 1), len(g["items"]))
        except (TypeError, ValueError):
            cover_no = 1
        cover = g["items"][cover_no - 1] if g["items"] else {}
        render(path, f'{g["title"]} Artwork | Nidhi Prakash Arts',
               g.get("description") or f'{g["title"]} artwork by Nidhi Prakash.', content, image=cover.get("image"))
        for old in g.get("redirect_from", []):
            redirects.append((old, path))
        cards.append(f'<a class="np-card" href="{path}"><img src="{esc(cover.get("thumb", DEFAULT_IMAGE))}" alt="" {shown_at(354, 767, 21)}>'
                     f'<div><h2>{esc(g["title"])}</h2><p>{len(g["items"])} pieces</p></div></a>')
    content = f"""<section class="np-page">
	<div class="container">
		<div class="title-heading-section">
			<h1 class="heading-title-h2">My Artwork</h1>
			<p class="np-lead">Artwork by Nidhi Prakash, Certified Zentangle Teacher. Enjoy it, and feel free to use it for your own learning. Pick a category to see the pieces. Some Zentangle pieces link to a step-by-step video.</p>
		</div>
		<div class="np-cards">
			{chr(10).join(cards)}
		</div>
		<p class="np-learn">Like to learn to draw like this? Nidhi teaches drawing, painting, Zentangle and mandalas in <a href="/#art-classes">live online classes</a>.</p>
	</div>
</section>"""
    render("/my-artwork/", "My Artwork | Nidhi Prakash Arts",
           "Zentangle, mandala, zendala, graphite, colored pencil and acrylic artwork by Nidhi Prakash, CZT.", content)


def redirect_page(to, absolute=False, keep_path=False):
    full = to if to.startswith("http") else SITE_URL + to
    url = full if absolute else to
    js = (f"location.replace({json.dumps(SITE_URL)}+location.pathname+location.search+location.hash)"
          if keep_path else f"location.replace({json.dumps(url)})")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Moved to nidhiprakasharts.com</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="{esc(full)}">
<script>{js}</script>
<meta http-equiv="refresh" content="0; url={esc(url)}">
</head><body><p>This page has moved to <a href="{esc(url)}">{esc(full)}</a>.</p></body></html>
"""


def build_nparts_forwarder(stub_paths):
    out = os.path.join(ROOT, "nparts-forward")
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(out)
    for name in ("index.html", "404.html"):
        open(os.path.join(out, name), "w", encoding="utf-8", newline="\n").write(redirect_page("/", True, True))
    for old, new in stub_paths:
        target = os.path.join(out, old, "index.html")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        open(target, "w", encoding="utf-8", newline="\n").write(redirect_page(new, absolute=True))
    open(os.path.join(out, "CNAME"), "w", encoding="utf-8", newline="\n").write("www.nparts.online\n")
    open(os.path.join(out, ".nojekyll"), "w").close()
    open(os.path.join(out, "README.md"), "w", encoding="utf-8", newline="\n").write(
        "# nparts.online forwarder\n\nGenerated by build.py in the nidhiprakasharts project: do not edit by hand.\n"
        "Every address on nparts.online forwards to the same address on https://www.nidhiprakasharts.com.\n")


def build_extras():
    render("/thank-you/", "Thank you | Nidhi Prakash Arts", "Your message has been sent.", """<section class="np-thanks">
	<div class="container">
		<h1 class="heading-title-h2">Thank you!</h1>
		<p>Your message has reached Nidhi. She'll email or call you within a day or two to set up a time for your free consultation.</p>
		<p>While you wait, try a <a href="/youtube/">free lesson on YouTube</a> or grab a <a href="/free-downloads/">free download</a>.</p>
		<div class="np-center"><a class="book-a-free-button mt-4" href="/">Back to the home page</a></div>
	</div>
</section>""", in_sitemap=False, noindex=True)
    prefix_rules = [(old[:-1], new) for old, new in redirects + EXTRA_REDIRECTS if old.endswith("*")]
    forward = ("<script>(function(){var b=" + json.dumps(BASE) + ",r=" + json.dumps(prefix_rules) + ",p=location.pathname;"
               "if(b&&p.indexOf(b)===0)p=p.slice(b.length);"
               "for(var i=0;i<r.length;i++)if(p.indexOf(r[i][0])===0){location.replace(b+r[i][1]);return}})()</script>")
    render("/404.html", "Page not found | Nidhi Prakash Arts", "", head_extra=forward, in_sitemap=False, noindex=True, content="""<section class="np-404">
	<div class="container">
		<h1 class="heading-title-h2">This page has moved or no longer exists</h1>
		<p class="np-lead">Try the <a href="/">home page</a>, the <a href="/#art-classes">art classes</a>, the <a href="/blog/">blog</a> or <a href="/my-artwork/">my artwork</a>.</p>
	</div>
</section>""")

    stubs = []
    for old, new in redirects + EXTRA_REDIRECTS:
        old = old.strip("/")
        if not old or old.endswith("*") or old == new.strip("/"):
            continue
        target = os.path.join(OUT, old, "index.html")
        if target in written or os.path.exists(target):
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        open(target, "w", encoding="utf-8", newline="\n").write(redirect_page(new))
        stubs.append((old, new))
    print(f"{len(stubs)} forwarding pages for old addresses")
    build_nparts_forwarder(stubs + [(p.strip("/"), p) for p in sitemap if p.strip("/")])

    open(os.path.join(OUT, "CNAME"), "w", encoding="utf-8", newline="\n").write(DOMAIN + "\n")
    open(os.path.join(OUT, ".nojekyll"), "w").close()
    if not FORM_ACCESS_KEY:
        sys.exit("FORM_ACCESS_KEY in build.py is empty, so the contact form can't send. Add the Web3Forms key.")

    urls = "\n".join(f"  <url><loc>{SITE_URL}{p}</loc>" + (f"<lastmod>{lastmod[p]}</lastmod>" if p in lastmod else "") + "</url>"
                     for p in sorted(set(sitemap)))
    open(os.path.join(OUT, "sitemap.xml"), "w", encoding="utf-8", newline="\n").write(
        f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n{urls}\n</urlset>\n')
    open(os.path.join(OUT, "robots.txt"), "w", encoding="utf-8", newline="\n").write(
        f"User-agent: *\nAllow: /\n\nSitemap: {SITE_URL}/sitemap.xml\n")


def apply_base():
    if not BASE:
        return
    for dirpath, _, files in os.walk(OUT):
        for name in files:
            if not name.endswith(".html"):
                continue
            path = os.path.join(dirpath, name)
            t = open(path, encoding="utf-8").read()
            t = re.sub(r"""(\s(?:href|src|srcset|action|data-np-string)=["'])/(?!/)""", lambda m: m.group(1) + BASE + "/", t)
            t = re.sub(r'\ssrcset="[^"]*"', lambda m: m.group(0).replace(", /", f", {BASE}/"), t)
            t = re.sub(r'(http-equiv="refresh" content="0; url=)/(?!/)', lambda m: m.group(1) + BASE + "/", t)
            t = re.sub(r'location\.replace\("/(?!/)', lambda m: 'location.replace("' + BASE + "/", t)
            open(path, "w", encoding="utf-8", newline="\n").write(t)


def build():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    shutil.copytree(os.path.join(ROOT, "static"), OUT)
    shrink_large_photos()
    build_pages()
    posts = build_blog()
    build_galleries()
    build_extras()
    webp_copies()
    apply_base()
    print(f"Built {len(written)} pages ({len(posts)} blog posts, {len(GALLERIES)} galleries) into site/")


def serve():
    import http.server
    import functools

    import subprocess
    import threading

    watched = [os.path.join(ROOT, d) for d in ("content", "templates", "static")] + [os.path.abspath(__file__)]
    state = {"built": time.time()}
    lock = threading.Lock()

    def newest_change():
        latest = 0
        for top in watched:
            if os.path.isfile(top):
                latest = max(latest, os.path.getmtime(top))
                continue
            for dirpath, _, files in os.walk(top):
                for f in files:
                    latest = max(latest, os.path.getmtime(os.path.join(dirpath, f)))
        return latest

    def rebuild_if_changed():
        with lock:
            if newest_change() > state["built"]:
                state["built"] = time.time()
                r = subprocess.run([sys.executable, os.path.abspath(__file__)], cwd=ROOT, capture_output=True, text=True)
                print((r.stdout + r.stderr).strip().splitlines()[-1] if (r.stdout + r.stderr).strip() else "rebuilt")

    class Handler(http.server.SimpleHTTPRequestHandler):
        def do_GET(self):
            path = urllib.parse.unquote(self.path.split("?")[0])
            if path.endswith("/") or path.endswith(".html"):
                rebuild_if_changed()
            local = os.path.join(OUT, path.lstrip("/"))
            if not os.path.exists(local) and not os.path.exists(os.path.join(local, "index.html")):
                body = open(os.path.join(OUT, "404.html"), "rb").read()
                self.send_response(404)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            return super().do_GET()

    port = int(os.environ.get("PORT", "8000"))
    print(f"Preview: http://localhost:{port}  (Ctrl+C to stop; pages rebuild by themselves after a change)")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=OUT)).serve_forever()


if __name__ == "__main__":
    build()
    if "--serve" in sys.argv:
        serve()
