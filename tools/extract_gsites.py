import glob
import html
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser

SRC, OUT = sys.argv[1], sys.argv[2]
SITE = "https://www.nidhiprakasharts.com"
TEXT_TAGS = {"p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "small"}


def clean_link(href):
    if "google.com/url" in href:
        q = urllib.parse.parse_qs(urllib.parse.urlparse(href).query).get("q")
        if q:
            return q[0]
    return href


class Walker(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.items, self.depth_section, self.text_stack, self.link = [], 0, [], None
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("script", "style"):
            self.skip += 1
        if tag == "section":
            self.depth_section += 1
            if self.depth_section == 1:
                self.items.append({"section": True})
        if not self.depth_section:
            return
        if tag == "img":
            src = a.get("src") or a.get("data-src") or ""
            if "googleusercontent" in src:
                self.items.append({"img": re.sub(r"=[swh]\d+.*$", "", src), "raw": html.unescape(src), "alt": a.get("alt", "")})
        elif tag == "iframe":
            src = a.get("src") or a.get("data-src") or ""
            if src:
                self.items.append({"iframe": src})
        elif tag in TEXT_TAGS and not self.text_stack:
            self.text_stack.append({"tag": tag, "text": "", "links": []})
        elif tag == "br" and self.text_stack:
            self.text_stack[-1]["text"] += "\n"
        elif tag == "a" and self.text_stack:
            self.link = [clean_link(a.get("href", "")), ""]

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip -= 1
        if tag == "section" and self.depth_section:
            self.depth_section -= 1
        if tag == "a" and self.link and self.text_stack:
            if self.link[0] and not self.link[0].startswith("#"):
                self.text_stack[-1]["links"].append(self.link)
            self.link = None
        if self.text_stack and tag == self.text_stack[-1]["tag"]:
            item = self.text_stack.pop()
            item["text"] = re.sub(r"[ \t ]+", " ", item["text"]).strip()
            if item["text"]:
                self.items.append(item)

    def handle_data(self, data):
        if self.skip:
            return
        if self.text_stack:
            self.text_stack[-1]["text"] += data
            if self.link:
                self.link[1] += data


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 site-migration"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read(), r.headers.get("Content-Type", "")


os.makedirs(OUT, exist_ok=True)
for fn in sorted(os.listdir(SRC)):
    if not fn.endswith(".html"):
        continue
    page = fn[:-5]

    def parse_live():
        live = fetch(SITE + "/" + page.replace("_", "/"))[0]
        open(os.path.join(SRC, fn), "wb").write(live)
        w = Walker()
        w.feed(live.decode("utf-8", "replace"))
        return [i for i in w.items if not ("text" in i and i["text"] in ("Page updated", "Report abuse", "Google Sites"))]

    items = parse_live()
    img_dir = os.path.join(OUT, page)
    n = 0
    seen = {}
    for idx, it in enumerate(items):
        if "img" not in it:
            continue
        if it["img"] in seen:
            it["file"] = seen[it["img"]]
            continue
        n += 1
        existing = glob.glob(os.path.join(img_dir, f"{n:03d}.*"))
        if existing:
            it["file"] = f"{page}/{os.path.basename(existing[0])}"
            seen[it["img"]] = it["file"]
            continue
        data = None
        for attempt in range(2):
            for url in (it["img"] + "=s0", it["raw"]):
                try:
                    data, ctype = fetch(url)
                    break
                except Exception as e:
                    err = e
            if data is not None:
                break
            fresh = parse_live()
            if len(fresh) == len(items) and "img" in fresh[idx]:
                for a, b in zip(items, fresh):
                    if "img" in a and "img" in b and "file" not in a:
                        a["img"], a["raw"] = b["img"], b["raw"]
        if data is None:
            print("  FAILED", page, it["raw"][:120], err)
            it["error"] = str(err)
            n -= 1
            continue
        ext = {"image/png": ".png", "image/gif": ".gif", "image/webp": ".webp"}.get(ctype.split(";")[0], ".jpg")
        os.makedirs(img_dir, exist_ok=True)
        name = f"{n:03d}{ext}"
        open(os.path.join(img_dir, name), "wb").write(data)
        it["file"] = f"{page}/{name}"
        seen[it["img"]] = it["file"]
    json.dump(items, open(os.path.join(OUT, page + ".json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(f"{page}: {sum(1 for i in items if 'img' in i)} images ({n} unique), {sum(1 for i in items if 'text' in i)} text blocks")
