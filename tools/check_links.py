import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import deque

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"
HERE = os.path.dirname(os.path.abspath(__file__))


def get(url):
    try:
        with urllib.request.urlopen(url, timeout=20) as r:
            return r.status, r.geturl(), r.headers.get("Content-Type", ""), r.read()
    except urllib.error.HTTPError as e:
        return e.code, url, "", e.read()


seen, broken, q = set(), [], deque(["/"])
checked_assets = {}
while q:
    path = q.popleft()
    if path in seen:
        continue
    seen.add(path)
    status, final, ctype, body = get(BASE + path)
    if status != 200 or final.endswith("/404.html"):
        broken.append((path, status, "page"))
        continue
    if "html" not in ctype:
        continue
    text = body.decode("utf-8", "replace")
    for attr, ref in re.findall(r'(href|src)="([^"]+)"', text):
        ref = ref.split("#")[0]
        if not ref or ref.startswith(("http", "mailto:", "tel:", "javascript:", "data:")):
            continue
        full = urllib.parse.urljoin(path, ref)
        if attr == "href" and (full.endswith("/") or not os.path.splitext(full)[1]):
            q.append(full)
        elif full not in checked_assets:
            checked_assets[full] = get(BASE + full)[0]
            if checked_assets[full] != 200:
                broken.append((full, checked_assets[full], f"linked from {path}"))

print(f"{len(seen)} pages, {len(checked_assets)} files checked")
old = os.path.join(HERE, "old_urls.txt")
if os.path.exists(old):
    bad_old = 0
    for line in open(old, encoding="utf-8"):
        u = line.strip()
        if not u or u.startswith("#"):
            continue
        status, final, _, body = get(BASE + u)
        hops = 0
        while status == 200 and hops < 5:
            m = re.search(rb'http-equiv="refresh" content="0; url=([^"#]+)', body)
            if not m:
                break
            status, final, _, body = get(urllib.parse.urljoin(final, m.group(1).decode()))
            hops += 1
        if status == 404 and b"location.replace(r[i][1])" in body:
            rules = re.search(rb"var r=(\[.*?\]\]),p=", body)
            path = urllib.parse.urlparse(final).path
            if rules and any(path.startswith(a) for a, _ in json.loads(rules.group(1))):
                status, final = 200, final + " (forwarded by 404 page)"
        if status != 200 or final.endswith("/404.html"):
            bad_old += 1
            broken.append((u, status, "old address"))
    print("old addresses checked")
for b in broken:
    print("BROKEN", *b)
print("OK" if not broken else f"{len(broken)} problems")
