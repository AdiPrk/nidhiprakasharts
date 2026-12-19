import json
import sys

for f in sys.argv[1:]:
    print("=====", f)
    for i in json.load(open(f, encoding="utf-8")):
        if "section" in i:
            print("---")
        elif "img" in i:
            print("  [IMG]", i.get("file") or i.get("error"))
        elif "iframe" in i:
            print("  [IFRAME]", i["iframe"][:110])
        else:
            links = " ".join(f"<{h}>" for _, h in i["links"]) if i["links"] else ""
            print("  ", i["tag"], i["text"][:220].replace("\n", " / "), links)
