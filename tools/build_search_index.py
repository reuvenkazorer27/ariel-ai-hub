"""Builds search-index.json for the Ariel AI Hub site search.

Run from anywhere:  python site/tools/build_search_index.py
Re-run before every publish that adds or changes a page.

Every page the home screen links to (the `tools` array in index.html) is
rendered in headless Edge first, so pages that are built by JavaScript
(the deck, the visual catalog, the wizards) are indexed by what a visitor
actually sees. Each page is cut into sections at its headings; long
sections are cut again into chunks of about CHUNK_WORDS words.

No third-party packages: only the standard library and the Edge that ships
with Windows. Author: Reuven Kazorer (ראובן קזורר).
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote

SITE = Path(__file__).resolve().parent.parent
OUT = SITE / "search-index.json"
VEC = SITE / "search-vectors.bin"          # int8 meaning vectors, one row per doc (see embed_index)
CONFIG = SITE / "search-config.json"       # {"worker": "<url of the hub-search Worker>"}
KEY_FILE = Path.home() / ".hub-search-key"  # build key for /embed-batch; never in the repo
CHUNK_WORDS = 110
EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]

SKIP_TAGS = {"script", "style", "noscript", "template", "svg", "nav", "button", "select", "option", "canvas", "iframe"}
HEAD_TAGS = {"h1", "h2", "h3", "h4"}
BLOCK_TAGS = {"p", "li", "td", "th", "dt", "dd", "summary", "blockquote", "figcaption", "pre", "h5", "h6",
              "div", "section", "article", "label", "tr", "details", "aside", "header", "footer", "main", "br"}
# Slide decks show one slide at a time; each slide is rendered on its own
# through the deck's hash route, and a result opens that slide directly.
DECKS = {"ai-session": {"slides": 13, "hash": "s={i}&t=0"}}
VOID = {"br", "img", "input", "meta", "link", "hr", "source", "wbr", "area", "base", "col", "embed", "track"}


class SectionParser(HTMLParser):
    """Collects (heading, heading_id, text) sections from rendered HTML."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.stack = []          # open tags, to know when a skipped subtree ends
        self.in_head = None      # tag name of the heading being read
        self.head_buf = []
        self.head_id = ""
        self.last_id = ""        # nearest id seen, as a fallback anchor
        self.sections = [{"h": "", "id": "", "parts": []}]
        self.hidden_depth = 0
        self.path = []           # (level, heading) of the open parent headings

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in VOID:
            if tag == "br":
                self._brk()
            return
        self.stack.append(tag)
        hidden = "hidden" in a or (a.get("aria-hidden") == "true") or re.search(r"display\s*:\s*none", a.get("style") or "")
        if tag in SKIP_TAGS or hidden:
            self.skip += 1
            self.stack[-1] = (tag, "skip")
            return
        if self.skip:
            return
        if a.get("id"):
            self.last_id = a["id"]
        if tag in HEAD_TAGS:
            self.in_head = tag
            self.head_buf = []
            self.head_id = a.get("id") or ""
        elif tag in BLOCK_TAGS:
            self._brk()

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        # pop to the matching tag (tolerates sloppy HTML)
        for i in range(len(self.stack) - 1, -1, -1):
            t = self.stack[i]
            name = t[0] if isinstance(t, tuple) else t
            if name == tag:
                for x in self.stack[i:]:
                    if isinstance(x, tuple):
                        self.skip -= 1
                del self.stack[i:]
                break
        if self.skip:
            return
        if self.in_head == tag:
            h = norm_space(" ".join(self.head_buf))
            self.in_head = None
            if h:
                lv = int(tag[1])
                while self.path and self.path[-1][0] >= lv:
                    self.path.pop()
                up = " › ".join(x for _, x in self.path)
                self.path.append((lv, h))
                self.sections.append({"h": h, "id": self.head_id, "up": up, "parts": []})
        elif tag in BLOCK_TAGS:
            self._brk()

    def handle_data(self, data):
        if self.skip:
            return
        if self.in_head:
            self.head_buf.append(data)
        else:
            self.sections[-1]["parts"].append(data)

    def _brk(self):
        if not self.in_head and not self.skip:
            self.sections[-1]["parts"].append("\n")


def norm_space(s):
    return re.sub(r"\s+", " ", s).strip()


def find_edge():
    for p in EDGE_CANDIDATES:
        if os.path.isfile(p):
            return p
    sys.exit("Microsoft Edge not found; it is needed to render pages built by JavaScript.")


def render(edge, path, profile, frag=""):
    url = "file:///" + quote(str(path).replace("\\", "/"), safe="/:") + (("#" + frag) if frag else "")
    r = subprocess.run(
        [edge, "--headless=new", "--disable-gpu", "--no-first-run", "--mute-audio",
         f"--user-data-dir={profile}", "--virtual-time-budget=8000", "--dump-dom", url],
        capture_output=True, timeout=120,
    )
    html = r.stdout.decode("utf-8", errors="replace")
    if len(html) < 200:  # render failed: fall back to the file on disk
        html = path.read_text(encoding="utf-8", errors="replace")
    return html


def read_tools():
    """The pages the home screen links to, straight from index.html's `tools` array."""
    src = (SITE / "index.html").read_text(encoding="utf-8")
    block = src[src.index("const tools = ["): src.index("];", src.index("const tools = ["))]
    tools = []
    for line in block.splitlines():
        m = lambda k: (re.search(k + r"\s*:\s*'([^']*)'", line) or [None, None])[1]
        if m("id") and m("src"):
            tools.append({"id": m("id"), "title": m("title"), "ic": m("ic"), "tag": m("tag"), "src": m("src"),
                          "desc": m("desc") or ""})
    return tools


def procedures():
    """The work procedures live on the home screen itself (#procList)."""
    src = (SITE / "index.html").read_text(encoding="utf-8")
    out = []
    for li in re.findall(r"<li>(.*?)</li>", src[src.index('id="procList"'):src.index("</ol>", src.index('id="procList"'))], re.S):
        h = norm_space(re.sub(r"<[^>]+>", " ", re.search(r"<h3>(.*?)</h3>", li, re.S)[1]))
        gist = norm_space(re.sub(r"<[^>]+>", " ", (re.search(r'<p class="gist">(.*?)</p>', li, re.S) or [None, ""])[1]))
        body = re.sub(r"<h3>.*?</h3>|<summary>.*?</summary>", " ", li, flags=re.S)
        text = norm_space(re.sub(r"<[^>]+>", " ", body))
        out.append((h, gist, text))
    return out


def chunks_of(sections, page_title):
    out = []
    for s in sections:
        lines = [norm_space(x) for x in "".join(s["parts"]).split("\n")]
        lines = [x for x in lines if len(x) > 1]
        # drop exact repeats inside a section (cards that repeat their own title)
        seen, uniq = set(), []
        for x in lines:
            if x not in seen:
                seen.add(x)
                uniq.append(x)
        words = " ".join(uniq).split()
        head = s["h"] or page_title
        if not words and not s["h"]:
            continue
        for i in range(0, max(len(words), 1), CHUNK_WORDS):
            piece = " ".join(words[i:i + CHUNK_WORDS + 15])  # small overlap
            if piece or i == 0:
                d = {"h": head, "a": s["id"], "t": piece}
                if s.get("up") and s["up"] != page_title:
                    d["up"] = s["up"].removeprefix(page_title + " › ")
                out.append(d)
    return out


def deck_chunks(edge, path, profile, deck, title):
    """One chunk per slide. Lines that repeat on most slides (the deck's own
    chrome: chapter strip, counters) are dropped."""
    slides = []
    for i in range(deck["slides"]):
        frag = deck["hash"].format(i=i)
        p = SectionParser()
        p.feed(render(edge, path, profile, frag))
        lines = []
        for s in p.sections:
            if s["h"]:
                lines.append(s["h"])
            lines += [norm_space(x) for x in "".join(s["parts"]).split("\n")]
        slides.append((frag, [x for x in lines if len(x) > 1]))
    counts = {}
    for _, ls in slides:
        for x in set(ls):
            counts[x] = counts.get(x, 0) + 1
    out = []
    for n, (frag, ls) in enumerate(slides, 1):
        keep = [x for x in dict.fromkeys(ls) if counts[x] <= max(2, len(slides) // 3)
                and not re.fullmatch(r"\d+\s*/\s*\d+|[\d\s%]+", x)]
        if keep:
            out.append({"h": f"שקף {n}: {keep[0][:60]}", "a": "#" + frag, "t": " ".join(keep)})
    return out


def inputs_hash():
    """Hash of every file the index is built from. The pre-push hook compares it
    with the committed index to know, in a second, whether the index is stale."""
    h = hashlib.sha1()
    files = [SITE / "index.html"] + [SITE / t["src"] for t in read_tools()]
    for f in sorted(set(files)):
        if f.is_file():
            h.update(f.relative_to(SITE).as_posix().encode())
            h.update(f.read_bytes().replace(b"\r\n", b"\n"))
    return h.hexdigest()[:16]


def worker_url():
    url = os.environ.get("HUB_SEARCH_URL") or json.loads(CONFIG.read_text(encoding="utf-8")).get("worker", "")
    return url.rstrip("/")


def embed_texts(texts):
    import urllib.request
    key = os.environ.get("HUB_SEARCH_KEY") or (KEY_FILE.read_text().strip() if KEY_FILE.exists() else "")
    if not key:
        raise RuntimeError(f"no build key: put it in {KEY_FILE} or HUB_SEARCH_KEY")
    out = []
    for i in range(0, len(texts), 40):
        req = urllib.request.Request(worker_url() + "/embed-batch", method="POST",
                                     data=json.dumps({"texts": texts[i:i + 40]}).encode(),
                                     headers={"Content-Type": "application/json", "X-Build-Key": key,
                                              "User-Agent": "hub-search-build/1"})   # Cloudflare refuses the default Python-urllib agent (403, error 1010)
        with urllib.request.urlopen(req, timeout=120) as r:
            out += json.loads(r.read())["vectors"]
    return out


def doc_text(doc, pages):
    """What the meaning vector is made from: a context line (page › parent headings ›
    section) and then the text, so a chunk that only says "run this command" still
    carries what it is about (idea taken from PageIndex's titled sections)."""
    page = pages.get(doc["p"], {})
    trail = [page.get("title", ""), doc.get("up", ""), doc["h"] if doc["h"] != page.get("title") else ""]
    head = " › ".join(x for x in trail if x)
    body = doc["t"] if not doc.get("card") else (page.get("desc") or doc["t"])
    return (head + "\n" + body).strip()


def embed_index(body):
    """Adds meaning vectors. Only docs whose text changed are sent to the
    Worker (hash per doc, Trove agent-knowledge p5 R1); the rest are reused."""
    import struct
    texts = [doc_text(d, body["pages"]) for d in body["docs"]]
    hashes = [hashlib.sha1(("bge-m3|" + t).encode()).hexdigest()[:12] for t in texts]
    old = {}
    if VEC.exists() and OUT.exists():
        prev = json.loads(OUT.read_text(encoding="utf-8")).get("vh") or []
        raw = VEC.read_bytes()
        n, dim = struct.unpack_from("<II", raw, 4)
        if n == len(prev):
            for k, h in enumerate(prev):
                old[h] = raw[16 + k * dim: 16 + (k + 1) * dim]
    todo = [k for k, h in enumerate(hashes) if h not in old]
    print(f"  vectors: {len(hashes) - len(todo)} reused, {len(todo)} to embed")
    fresh = dict(zip(todo, embed_texts([texts[k] for k in todo]))) if todo else {}
    dim = len(next(iter(fresh.values()))) if fresh else len(next(iter(old.values())))
    rows = []
    for k, h in enumerate(hashes):
        if k in fresh:
            v = fresh[k]
            n2 = sum(x * x for x in v) ** 0.5 or 1.0
            rows.append(bytes((round(x / n2 * 127) & 0xFF) for x in v))
        else:
            rows.append(old[h])
    VEC.write_bytes(struct.pack("<IIII", 0x48564543, len(rows), dim, 0) + b"".join(rows))
    body["vh"] = hashes
    return body


def write_index(body):
    body.pop("hash", None)
    raw = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    body["hash"] = hashlib.sha1(raw.encode()).hexdigest()[:10]
    OUT.write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def main():
    edge = find_edge()
    tools = read_tools()
    docs = []
    with tempfile.TemporaryDirectory() as profile:
        for t in tools:
            path = SITE / t["src"]
            if not path.is_file():
                print(f"  skip {t['id']}: {t['src']} not found")
                continue
            # the card on the home screen: title + description, opens the page at its top
            docs.append({"p": t["id"], "h": t["title"], "a": "", "t": t["desc"], "card": 1})
            if t["id"] in DECKS:
                cs = deck_chunks(edge, path, profile, DECKS[t["id"]], t["title"])
                docs += [{"p": t["id"], **c} for c in cs]
                print(f"  {t['id']:<22} {len(cs):>4} slides  {sum(len(c['t']) for c in cs):>7} chars")
                continue
            html = render(edge, path, profile)
            p = SectionParser()
            p.feed(html)
            cs = chunks_of(p.sections, t["title"])
            for c in cs:
                docs.append({"p": t["id"], **c})
            print(f"  {t['id']:<22} {len(cs):>4} chunks  {sum(len(c['t']) for c in cs):>7} chars")
    # each procedure is its own result: title + its one-line gist, opened on the home screen
    pages = {t["id"]: {"title": t["title"], "ic": t["ic"], "tag": t["tag"], "src": t["src"], "desc": t["desc"]} for t in tools}
    for n, (h, gist, text) in enumerate(procedures(), 1):
        pid = f"_proc{n}"
        pages[pid] = {"title": h, "ic": "scroll-text", "tag": "נוהל עבודה", "src": "", "desc": gist}
        docs.append({"p": pid, "h": h, "a": "proc", "t": text, "card": 1})
    body = {"v": 3, "inputs": inputs_hash(), "pages": pages, "docs": docs}
    embed_index(body)
    write_index(body)
    print(f"wrote {OUT.name}: {len(docs)} chunks from {len(pages)} pages, {OUT.stat().st_size // 1024} KB"
          f" + {VEC.name} {VEC.stat().st_size // 1024} KB")
    for b in check_verified(body):
        print("WARNING chat-verified.json:", b)


def check_verified(index):
    """chat-verified.json: every entry well formed, every link pointing at a page (and
    heading) that is still in the index. Returns a list of problems."""
    path = SITE / "chat-verified.json"
    if not path.exists():
        return []
    try:
        items = json.loads(path.read_text(encoding="utf-8")).get("items", [])
    except ValueError as e:
        return [f"chat-verified.json does not parse: {e}"]
    pages, heads = index.get("pages", {}), {(d["p"], d["h"]) for d in index.get("docs", [])}
    bad, seen = [], set()
    for it in items:
        name = it.get("id") or "?"
        if name in seen:
            bad.append(f"{name}: id used twice")
        seen.add(name)
        if it.get("status") not in ("draft", "approved"):
            bad.append(f"{name}: status must be draft or approved")
        if not it.get("q") or not it.get("answer"):
            bad.append(f"{name}: needs q (questions) and answer")
        if not it.get("must"):
            bad.append(f"{name}: needs must (word groups that name the kind of question)")
        if it.get("status") == "approved" and not (it.get("by") and it.get("date")):
            bad.append(f"{name}: an approved entry needs by and date")
        for link in it.get("links", []):
            if link.get("p") not in pages:
                bad.append(f"{name}: link to page {link.get('p')} that is not in the index")
            elif link.get("h") and (link["p"], link["h"]) not in heads:
                bad.append(f"{name}: heading '{link['h']}' is no longer on page {link['p']}")
    return bad


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if "--check" in sys.argv:   # exit 1 when the index or its vectors are older than the pages
        import struct
        cur = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
        n_vec = struct.unpack_from("<I", VEC.read_bytes(), 4)[0] if VEC.exists() else -1
        ok = cur.get("inputs") == inputs_hash() and n_vec == len(cur.get("docs", [])) == len(cur.get("vh", []))
        print("search index is up to date" if ok else "search index is stale: run python tools/build_search_index.py")
        sys.exit(0 if ok else 1)
    if "--check-verified" in sys.argv:   # exit 1 when chat-verified.json points at pages that are gone
        bad = check_verified(json.loads(OUT.read_text(encoding="utf-8")))
        for b in bad:
            print("chat-verified.json:", b)
        print("chat-verified.json is valid" if not bad else f"chat-verified.json: {len(bad)} problem(s)")
        sys.exit(1 if bad else 0)
    if "--vectors-only" in sys.argv:   # re-embed the current index without rendering pages again
        body = json.loads(OUT.read_text(encoding="utf-8"))
        embed_index(body)
        write_index(body)
        print(f"wrote {VEC.name}: {VEC.stat().st_size // 1024} KB")
        sys.exit(0)
    main()
