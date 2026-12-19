import html
import json
import os
import re

from PIL import Image, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "_source", "gsites", "extracted")
GALLERY = os.path.join(ROOT, "content", "gallery")
PAGES = os.path.join(ROOT, "content", "pages")
BLOG = os.path.join(ROOT, "content", "blog")
IMAGES = os.path.join(ROOT, "static", "images")

FULL, THUMB = 1800, 720

GALLERIES = [
    ("zentangle", "Zentangle", "my-artwork_zentangle",
     "Zentangle® tiles, Zendala tiles and Zentangle-inspired art (ZIA), many with a step-by-step video on YouTube.",
     ["/zentangle-inspired-artwork"]),
    ("mandala", "Mandala", "my-artwork_mandala", "Hand-drawn mandalas: symmetry, sacred geometry and pattern.", []),
    ("zendala", "Zendala", "my-artwork_zendala", "Zendalas: the meditative meeting point of Zentangle® patterns and the mandala circle.", []),
    ("graphite-charcoal", "Graphite & Charcoal", "my-artwork_graphite-charcoal",
     "Studies in value, texture, perspective and composition with graphite and charcoal.", []),
    ("colored-pencil", "Colored Pencil", "my-artwork_colored-pencil", "Colored pencil artwork, layered and blended.", []),
    ("acrylic", "Acrylic", "my-artwork_acrylic", "Acrylic paintings.", []),
    ("inktober2020", "Inktober 2020", "my-artwork_inktober2020", "", []),
]

FOOTER_TEXT = {"Nidhi Prakash nidhi@nidhiprakasharts.com"}
YOUTUBE = re.compile(r"https?://(www\.)?(youtu\.be|youtube\.com)/\S+")


def load(page):
    items = json.load(open(os.path.join(SRC, page + ".json"), encoding="utf-8"))
    return [i for i in items if i.get("text") not in FOOTER_TEXT]


def save_image(src_rel, dest_dir, name):
    src = os.path.join(SRC, src_rel)
    os.makedirs(os.path.join(IMAGES, dest_dir, "thumb"), exist_ok=True)
    im = ImageOps.exif_transpose(Image.open(src))
    has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
    if has_alpha:
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im.convert("RGBA"), mask=im.convert("RGBA").split()[-1])
        im = bg
    else:
        im = im.convert("RGB")
    full = im.copy()
    full.thumbnail((FULL, FULL), Image.LANCZOS)
    full.save(os.path.join(IMAGES, dest_dir, name + ".jpg"), "JPEG", quality=85, optimize=True, progressive=True)
    thumb = im.copy()
    thumb.thumbnail((THUMB, THUMB * 3), Image.LANCZOS)
    thumb.save(os.path.join(IMAGES, dest_dir, "thumb", name + ".jpg"), "JPEG", quality=80, optimize=True, progressive=True)
    return f"/images/{dest_dir}/{name}.jpg", f"/images/{dest_dir}/thumb/{name}.jpg", thumb.size


def caption_lines(text):
    lines = []
    for line in text.split("\n"):
        line = line.strip()
        if not line or line.startswith("©"):
            continue
        lines.append(line)
    return lines


def gallery_items(items, dest):
    out, intro, current = [], [], None
    for it in items:
        if "img" in it:
            if "file" not in it:
                continue
            full, thumb, size = save_image(it["file"], dest, f"{len(out) + 1:03d}")
            current = {"image": full, "thumb": thumb, "width": size[0], "height": size[1],
                       "title": "", "caption": "", "video": ""}
            out.append(current)
        elif "text" in it:
            text = it["text"]
            video = next((h for h, _ in it["links"] if YOUTUBE.match(h)), "") or (
                YOUTUBE.match(text).group(0) if YOUTUBE.match(text) else "")
            if current is None:
                intro.append(text)
                continue
            if video and YOUTUBE.sub("", text).strip() == "":
                current["video"] = current["video"] or video
                continue
            lines = caption_lines(text)
            if not lines:
                continue
            if not current["title"] and it["tag"] in ("h1", "h2", "h3", "small", "p"):
                title = lines[0].strip()
                if len(title) > 1 and title[0] == title[-1] and title[0] in "'\"":
                    title = title[1:-1].strip()
                current["title"] = title
                lines = lines[1:]
            if lines:
                current["caption"] = " · ".join(filter(None, [current["caption"]] + lines))
    return intro, out


os.makedirs(GALLERY, exist_ok=True)
for order, (slug, title, page, blurb, old) in enumerate(GALLERIES, 1):
    intro, items = gallery_items(load(page), f"artwork/{slug}")
    data = {
        "title": title,
        "order": order,
        "description": blurb,
        "intro": intro,
        "redirect_from": old,
        "items": items,
    }
    json.dump(data, open(os.path.join(GALLERY, slug + ".json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(f"gallery {slug}: {len(items)} images, {sum(1 for i in items if i['title'])} with titles")


def write_page(name, fields, body):
    lines = ["---"] + [f"{k}: {v}" for k, v in fields.items() if v] + ["---"]
    open(os.path.join(PAGES, name + ".html"), "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n" + body.strip() + "\n")
    print("page", name)


def esc(s):
    return html.escape(s, quote=False)


def link(href, text):
    return f'<a href="{html.escape(href)}" target="_blank" rel="noopener noreferrer">{esc(text)}</a>'


def page_shell(eyebrow, heading, lead, inner):
    lead_html = f'\n\t\t\t<p class="np-lead">{lead}</p>' if lead else ""
    return f"""<section class="np-page">
	<div class="container">
		<div class="title-heading-section">
			<h6 class="subheading-title-h6">{eyebrow}</h6>
			<h1 class="heading-title-h2">{heading}</h1>{lead_html}
		</div>
{inner}
	</div>
</section>"""


items = load("free-downloads")
figs = []
for it in items:
    if "file" in it:
        n = len(figs) + 1
        full, thumb, _ = save_image(it["file"], "free-downloads", f"{n:03d}")
        figs.append(f'\t\t\t<figure><a href="{full}" data-fancybox="downloads" data-caption="Free download {n}"><img src="{thumb}" alt="Free printable artwork {n} by Nidhi Prakash" loading="lazy"></a>'
                    f'<figcaption><a class="np-video" href="{full}" download>Download</a></figcaption></figure>')
write_page("free-downloads", {
    "title": "Free Downloads | Nidhi Prakash Arts",
    "description": "Free printable mandala, Zentangle and coloring pages by Nidhi Prakash.",
    "path": "/free-downloads/",
    "redirect_from": "/freedownloads",
}, page_shell("Free Downloads", "Free Printables", "Free pages to print, color and practice with. Click a picture to see it larger, or use Download to save it.",
              '\t\t<div class="np-gallery">\n' + "\n".join(figs) + "\n\t\t</div>"))

items = load("material-list")
groups, cur, pending = [], None, None
for it in items:
    if "text" not in it:
        continue
    t = it["text"].strip()
    if t.startswith("Materials for Art Sessions"):
        continue
    if t.startswith("Amazon - "):
        cur = (t.replace("Amazon - ", "").replace(" Links", ""), [])
        groups.append(cur)
        continue
    if t.startswith("http"):
        if pending and cur is not None:
            cur[1].append((pending, t.split()[0]))
        pending = None
    else:
        pending = t
inner = ""
for region, links in groups:
    lis = "\n".join(f"\t\t\t\t<li>{esc(name)}: {link(url, 'Buy')}</li>" for name, url in links)
    inner += f'\t\t<div class="np-prose">\n\t\t\t<h2>Amazon {esc(region)}</h2>\n\t\t\t<ul class="np-links">\n{lis}\n\t\t\t</ul>\n\t\t</div>\n'
write_page("material-list", {
    "title": "Material List | Nidhi Prakash Arts",
    "description": "The art supplies used in Nidhi Prakash's classes and YouTube sessions: Zentangle tiles, pens, pencils, paints and tools.",
    "path": "/material-list/",
}, page_shell("Art Supplies", "Material List", "The materials we use in classes and in the YouTube sessions. Links go to Amazon.", inner.rstrip()))

items = load("youtube-sessions")
texts = [i for i in items if "text" in i]


def find_link(word):
    for i in texts:
        if word in i["text"]:
            return i["links"][0][0] if i["links"] else ""
    return ""


cal_ios = next((i["links"][0][0] for i in texts if "iPhone" in i["text"] and i["links"]), "")
cal_android = next((i["links"][0][0] for i in texts if "Android: Click" in i["text"] and i["links"]), "")
shots = []
for it in items:
    if "file" in it:
        full, thumb, _ = save_image(it["file"], "youtube-sessions", f"{len(shots) + 1:03d}")
        shots.append(f'<figure><a href="{full}" data-fancybox="calendar"><img src="{thumb}" alt="Adding the session calendar on a phone, step {len(shots) + 1}" loading="lazy"></a></figure>')
body = f"""		<div class="np-prose">
			<p>Start your weekends on the perfect note. Join me each week for <strong>live Mandala, Zendala and Zentangle® sessions</strong>. All sessions are free and live on YouTube, with separate channels for Hindi and English.</p>
			<ul>
				<li><strong>Hindi sessions (Fridays):</strong> {link("https://www.youtube.com/nidhiprakashartshindi", "youtube.com/nidhiprakashartshindi")}</li>
				<li><strong>English sessions (Saturdays and Sundays):</strong> {link("https://www.youtube.com/nidhiprakasharts", "youtube.com/nidhiprakasharts")}</li>
			</ul>
			<p>Want to have the materials ready? See the <a href="/material-list/">material list</a>.</p>
			<h2>Add the schedule to your calendar</h2>
			<ul>
				{"<li>" + link(cal_ios, "Add to iPhone calendar") + "</li>" if cal_ios else ""}
				{"<li>" + link(cal_android, "Add to Android calendar") + " (then tap the + at the bottom of the screen)</li>" if cal_android else ""}
			</ul>
		</div>
		<div class="np-gallery mt-4">
			{chr(10).join(shots)}
		</div>"""
write_page("youtube-sessions", {
    "title": "Free Live YouTube Sessions | Nidhi Prakash Arts",
    "description": "Free weekly live Mandala, Zendala and Zentangle sessions on YouTube, in English and Hindi.",
    "path": "/youtube-sessions/",
}, page_shell("Free Live Sessions", "YouTube Sessions", "", body))

items = load("mandala-world-vol1")
cover = next(i for i in items if "file" in i)
full, thumb, _ = save_image(cover["file"], "books", "mandala-world-vol1")
blurb = next(i["text"] for i in items if "text" in i and i["text"].startswith("Immerse"))
stores = [(i["text"].split(" Click")[0].replace("For ", ""), i["links"][0][0]) for i in items
          if "text" in i and i["text"].startswith("For Amazon") and i["links"]]
lis = "\n".join(f"\t\t\t\t\t<li>{link(u, s)}</li>" for s, u in stores)
body = f"""		<div class="row align-items-center g-5">
			<div class="col-md-5 text-center"><a href="{full}" data-fancybox="book"><img class="img-fluid border-radius-10px" src="{thumb}" alt="Mandala World Volume 1, a mandala coloring and shading book by Nidhi Prakash"></a></div>
			<div class="col-md-7">
				<div class="np-prose">
					<p>{esc(blurb)}</p>
					<p>Choose the Amazon store for your country:</p>
					<ul class="np-links">
{lis}
					</ul>
				</div>
			</div>
		</div>"""
write_page("mandala-world-vol1", {
    "title": "Mandala World Vol 1: Coloring & Shading Book | Nidhi Prakash Arts",
    "description": "35 digitally hand-drawn mandalas by Nidhi Prakash, perfect for shading or coloring. Available on Amazon worldwide.",
    "path": "/mandala-world-vol1/",
}, page_shell("Available on Amazon", "Mandala Coloring &amp; Shading Book", "", body))

items = load("my-artwork_my-tangles_florile-tangle")
parts, n = [], 0
for it in items:
    if "file" in it:
        n += 1
        full, thumb, _ = save_image(it["file"], "blog/florile-tangle", f"{n:02d}")
        parts.append(f'<p><a href="{full}" data-fancybox="post"><img src="{full}" alt="Florile tangle by Nidhi Prakash, image {n}" style="max-width:100%;height:auto"></a></p>')
    elif "text" in it and it["tag"] == "p" and it["text"] != "My Tangles":
        t = esc(it["text"])
        for href, label in it["links"]:
            if label.strip() and "sites.google" not in href and not href.startswith("/"):
                t = t.replace(esc(label.strip()), f'<a href="{html.escape(href)}">{esc(label.strip())}</a>', 1)
        parts.append(f"<p>{t}</p>")
os.makedirs(BLOG, exist_ok=True)
lines = ["---", "title: Florile Tangle", "date: 2024-07-20", "categories: Zentangle, Zen art",
         "image: /images/blog/florile-tangle/01.jpg",
         "excerpt: I am thrilled to present the new 'FLORILE' tangle to all of you, a grid tangle with step-by-step instructions.",
         "path: /blog/florile-tangle/", "redirect_from: /my-artwork/my-tangles/florile-tangle", "---"]
open(os.path.join(BLOG, "2024-07-20-florile-tangle.html"), "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n" + "\n\n".join(parts) + "\n")
print("post florile-tangle")
