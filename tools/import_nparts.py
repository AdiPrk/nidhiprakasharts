import html
import os
import re
import shutil
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "_source", "nparts", "raw")
MIRROR = os.path.join(ROOT, "_source", "nparts", "site")
PAGES = os.path.join(ROOT, "content", "pages")
BLOG = os.path.join(ROOT, "content", "blog")
STATIC = os.path.join(ROOT, "static")

CATEGORIES = {
    "1": ("Mandala", "mandala"), "2": ("Zendala", "zendala"), "3": ("Zentangle", "zentangle"),
    "4": ("Drawing skills", "drawing-skills"), "5": ("Graphite Art", "graphite-art"),
    "6": ("Zen art", "zen-art"), "10": ("Sacred Geometry", "sacred-geometry"),
}
POST_SLUGS = {
    "1": "my-first-blog-introduction", "2": "pattern-drawing-and-me", "3": "mandala-basics",
    "4": "zentangle", "8": "creating-mandalas-based-on-chakras", "16": "worthwhile-tangle",
    "17": "vesica-piscis-sacred-geometry", "18": "hearts-up-and-down-tangle",
    "19": "heart-flare-tangle", "20": "spy-spring-tangle", "21": "kinari-1-border-frame-tangle",
    "22": "kinari-2-hourglass-border-frame-tangle", "23": "kinari-3-border-frame-tangle",
    "24": "inktober-and-inktobertangles-prompts", "25": "all-about-chakras",
    "27": "kinari-4-tangle", "28": "kinari-5-zowlyn-tangle", "29": "pokett-and-patakka-1-tangles",
}
CLASS_SLUGS = {"1": "budding-artist", "5": "artistic-horizons", "6": "acrylic-adventure", "7": "zen-art"}

PAGE_MAP = {
    "home": ("index", "/", ["/home", "/login", "/register"]),
    "about": ("about", "/about/", ["/about-me"]),
    "contactme": ("contact", "/contact/", ["/contactme", "/contact-me"]),
    "faq": ("faq", "/faq/", []),
    "privacy_policy": ("privacy-policy", "/privacy-policy/", ["/privacy_policy"]),
    "skill-based-lessons": ("skill-based-lessons", "/skill-based-lessons/", []),
}
for cid, slug in CLASS_SLUGS.items():
    PAGE_MAP[f"class-details_{cid}"] = (f"classes-{slug}", f"/classes/{slug}/", [f"/class-details/{cid}"])


def rewrite_links(s):
    s = s.replace("https://www.nparts.online", "https://nparts.online")
    s = re.sub(r"https://nparts\.online/+", "/", s)

    def blog_detail(m):
        return f'/blog/{POST_SLUGS.get(m.group(1), m.group(1))}/'
    s = re.sub(r'/?blog-details/(\d+)[^"\']*', blog_detail, s)
    s = re.sub(r'(["\'])/?blog/(\d+)(["\'])', lambda m: f'{m.group(1)}/blog/category/{CATEGORIES[m.group(2)][1]}/{m.group(3)}', s)
    s = re.sub(r'(["\'])/?blog(["\'])', r"\1/blog/\2", s)
    s = re.sub(r'(["\'])/?class-details/(\d+)(["\'])', lambda m: f'{m.group(1)}/classes/{CLASS_SLUGS[m.group(2)]}/{m.group(3)}', s)
    for old, new in (("contactme", "/contact/"), ("about", "/about/"), ("faq", "/faq/"),
                     ("privacy_policy", "/privacy-policy/"), ("freedownloads", "/free-downloads/"),
                     ("skill-based-lessons", "/skill-based-lessons/"), ("register", "/contact/"),
                     ("login", "/contact/"), ("zentangle-inspired-artwork", "/my-artwork/zentangle/")):
        s = re.sub(rf'(["\'])/?{re.escape(old)}(["\'])', rf"\1{new}\2", s)
    s = s.replace('href="/"', 'href="/"').replace("mailto:nidhi@nidhiPrakasharts.com", "mailto:nidhi@nidhiprakasharts.com")
    return s


def strip_php_errors(s):
    return re.sub(r'(?s)<div style="border:1px solid #990000;.*?</div>', "", s)


def body_of(raw):
    start = raw.find("</header>") + len("</header>")
    end = raw.find('<section class="mandala-coloring-book">')
    return raw[start:end]


def tidy(s):
    s = re.sub(r"(?s)<!--.*?-->", "", s)
    s = re.sub(r"[ \t]+\n", "\n", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip() + "\n"


def meta(raw, name):
    m = re.search(rf'<meta name="{name}" content="([^"]*)"', raw)
    return html.unescape(m.group(1)).strip() if m else ""


def title_of(raw):
    m = re.search(r"(?s)<title>(.*?)</title>", raw)
    return html.unescape(m.group(1)).strip() if m else "Nidhi Prakash Arts"


def front_matter(fields):
    lines = ["---"]
    for k, v in fields.items():
        if v is None or v == "" or v == []:
            continue
        if isinstance(v, list):
            v = ", ".join(v)
        lines.append(f"{k}: {v}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def read(name):
    return open(os.path.join(RAW, name + ".html"), encoding="utf-8").read()


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 site-migration"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read(), r.headers.get("Content-Type", "")


for sub in ("assets", "uploads"):
    dst = os.path.join(STATIC, sub)
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    shutil.copytree(os.path.join(MIRROR, sub), dst)

os.makedirs(PAGES, exist_ok=True)
for old, (fname, path, redirects) in PAGE_MAP.items():
    raw = read(old)
    body = tidy(rewrite_links(strip_php_errors(body_of(raw))))
    fm = front_matter({
        "title": title_of(raw),
        "description": meta(raw, "description"),
        "path": path,
        "redirect_from": redirects,
    })
    open(os.path.join(PAGES, fname + ".html"), "w", encoding="utf-8", newline="\n").write(fm + body)
    print("page", old, "->", path)

os.makedirs(BLOG, exist_ok=True)
listing = read("blog")
cards = {}
for m in re.finditer(
        r'(?s)<a class="view-post-btn" href="https://nparts\.online/blog-details/(\d+)[^"]*">\s*'
        r'<img src="([^"]+)".*?<h5 class="blogs_heading_h5">.*?>(.*?)</a></h5>(.*?)'
        r'<h6>([^<]+)</h6>\s*</div>\s*<p>(.*?)</p>', listing):
    pid, img, title, cats_html, date, excerpt = m.groups()
    cards[pid] = {
        "image": img.replace("https://nparts.online", ""),
        "title": html.unescape(title).replace("\xa0", " ").strip(),
        "categories": [html.unescape(c).strip() for c in re.findall(r'categories_btn active_btn">([^<]+)<', cats_html)],
        "date": date.strip(),
        "excerpt": html.unescape(re.sub(r"<[^>]+>", "", excerpt)).replace("\xa0", " ").strip(),
    }

inline_dir = os.path.join(STATIC, "uploads", "blogs", "inline")
os.makedirs(inline_dir, exist_ok=True)
MONTHS = {m: i for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}
for pid, slug in POST_SLUGS.items():
    raw = read(f"blog-details_{pid}")
    card = cards[pid]
    start = raw.find('<div class="col-sm-12">', raw.find("blog-detail-title"))
    start += len('<div class="col-sm-12">')
    end = raw.find("</section>", start)
    body = raw[start:end]
    body = re.sub(r"(?s)(\s*</div>)+\s*$", "", body)
    body = rewrite_links(strip_php_errors(body))
    n = 0

    def localise(m):
        global n
        url = html.unescape(m.group(1))
        n += 1
        try:
            data, ctype = fetch(url)
        except Exception as e:
            print("   could not download inline image", url[:80], e)
            return m.group(0)
        ext = {"image/png": ".png", "image/gif": ".gif", "image/webp": ".webp"}.get(ctype.split(";")[0], ".jpg")
        name = f"{slug}-{n:02d}{ext}"
        open(os.path.join(inline_dir, name), "wb").write(data)
        return f'src="/uploads/blogs/inline/{name}"'
    body = re.sub(r'src="(https://lh\d[^"]*googleusercontent\.com/[^"]+)"', localise, body)
    body = re.sub(r' id="docs-internal-guid-[^"]+"', "", body)
    body = re.sub(r"<p( dir=\"ltr\")?>\s*(&nbsp;|\xa0)?\s*</p>", "<p>&nbsp;</p>", body)
    mon, day, year = card["date"].replace(",", "").split()
    iso = f"{year}-{MONTHS[mon]:02d}-{int(day):02d}"
    fm = front_matter({
        "title": card["title"],
        "date": iso,
        "categories": card["categories"],
        "image": card["image"],
        "excerpt": card["excerpt"],
        "path": f"/blog/{slug}/",
        "redirect_from": [f"/blog-details/{pid}"],
    })
    open(os.path.join(BLOG, f"{iso}-{slug}.html"), "w", encoding="utf-8", newline="\n").write(fm + tidy(body))
    print("post", pid, "->", slug, f"({n} inline images)")
