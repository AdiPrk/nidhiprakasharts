import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LISTS = ("redirect_from", "categories")
ORDER = ["title", "date", "categories", "image", "excerpt", "description", "path", "redirect_from", "draft"]


def old_parse(text):
    m = re.match(r"---\n(.*?)\n---\n?", text, re.S)
    if not m:
        sys.exit("no front matter")
    meta = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    for key in LISTS:
        if key in meta:
            meta[key] = [x.strip() for x in meta[key].split(",") if x.strip()]
    return meta, text[m.end():]


def dump(meta):
    keys = [k for k in ORDER if k in meta] + [k for k in meta if k not in ORDER]
    out = []
    for k in keys:
        v = meta[k]
        if isinstance(v, list):
            out.append(f"{k}: [" + ", ".join(json.dumps(x, ensure_ascii=False) for x in v) + "]")
        elif k == "date" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
            out.append(f"{k}: {v}")
        elif k == "draft":
            out.append(f"{k}: {'true' if v.lower() in ('yes', 'true') else 'false'}")
        else:
            out.append(f"{k}: {json.dumps(v, ensure_ascii=False)}")
    return "---\n" + "\n".join(out) + "\n---\n"


COMMENT_BOX = re.compile(r'\s*</div>\s*</div>\s*<hr>\s*<div class="row">\s*<div class="col-sm-12 mt-4">.*\Z', re.S)
EMPTY_TAIL = re.compile(r'(\s*<p>(&nbsp;|\s|<br\s*/?>)*</p>)+\s*\Z')

for sub in ("pages", "blog"):
    d = os.path.join(ROOT, "content", sub)
    for name in sorted(os.listdir(d)):
        if not name.endswith(".html"):
            continue
        f = os.path.join(d, name)
        text = open(f, encoding="utf-8").read()
        if re.match(r"---\n[^\n]*: \"", text) or re.match(r"---\ntitle: \"", text):
            print("already done:", name)
            continue
        meta, body = old_parse(text)
        note = ""
        if sub == "blog":
            slug = re.sub(r"^\d{4}-\d{2}-\d{2}-", "", name[:-5])
            if meta.get("path") == f"/blog/{slug}/":
                del meta["path"]
            elif "path" in meta:
                note += f" (keeps path {meta['path']})"
            new_body, n = COMMENT_BOX.subn("", body)
            if n:
                note += " (comment box removed)"
            new_body = EMPTY_TAIL.sub("", new_body).rstrip() + "\n"
            body = new_body
        open(f, "w", encoding="utf-8", newline="\n").write(dump(meta) + body)
        print("rewrote", name + note)
