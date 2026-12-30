#!/usr/bin/env python3
"""List what nearby businesses and the rest of the market charge, from their own web pages.

Paid through the eververb or tenjin command, never above --max-spend:
  map search  $0.0012 for each --query and --near pair, and at most one place lookup
  web search  $0.004 for each --market, and for each 7 of the 35 nearest sites that gave no price
  PDF reader  $0.0017 for each PDF price list
Free: the home page and up to 7 price pages of each nearby website.

Writes <out>.txt (for each --row, the price lines of up to 30 sellers, nearest first)
and <out>.csv (every nearby business, and how its website was read).
With only --market it makes one more web search, and takes the distances from nearby.csv.
"""
import argparse, csv, html, ipaddress, json, math, re, shutil, statistics, subprocess, sys, time
import urllib.request, urllib.robotparser
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path
from urllib.parse import urljoin, urlparse

ANY, EXA = "https://api.getanyapi.com/v1/run/", "https://api.exa.ai/search"
MAP_USD, PDF_USD, EXA_USD = 0.0012, 0.0017, 0.004
KEEP, MOST = 400, 45  # characters for each seller, and sellers, in one row
AGENT = "price-scout/1.0 (reads public price pages)"
SHARED = ("facebook.", "instagram.", "yelp.", "google.", "linktr.ee", "linkedin.", "tiktok.", "maps.app", "booksy.", "square.site")
PRICE_LINK = re.compile(r"(?i)pric|fees|(?<![a-z])fee(?![a-z])|rates|(?<![a-z])rate(?![a-z])|cost|tarif|uninsured|charge|packag|tuition")
MAYBE_LINK = re.compile(r"(?i)servic|regist|enrol|faq|plan|quote|membership|invest|policies|(?:office|clinic).?polic")
MONEY = re.compile(r"[$£€]\s?\d[\d,]*(?:\.\d\d)?(?![0-9a-f]*:props)")  # "$4b:props" is page code
SHARE = re.compile(MONEY.pattern + r"|(?i:(?<![\d.])\d{1,2}(?:\.\d{1,3})?\s?(?:%|per ?cent\b)|\b(?:one|half|1|½|two)\b[\w\s]{0,12}month.{0,3}s?\s+rent)")
START = time.time()


def host(url):
    return (urlparse(url).hostname or "").lower().replace("www.", "", 1)


def public(url):
    name = host(url)
    try:
        ipaddress.ip_address(name)
        return False
    except ValueError:
        return urlparse(url).scheme in ("http", "https") and "." in name and not name.endswith((".local", ".internal"))


def areas(words):
    """The postal areas in a text: a US ZIP code after a state, or the first half of a Canadian code."""
    return {a or b for a, b in re.findall(r"\b(?:[A-Z]{2} (\d{5})|([A-Z]\d[A-Z]) ?\d[A-Z]\d)\b", words)}


def km(a, b):
    r = math.pi / 180
    h = math.sin((a[0] - b[0]) * r / 2) ** 2 + math.cos(a[0] * r) * math.cos(b[0] * r) * math.sin((a[1] - b[1]) * r / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


class Payer:
    def __init__(self, limit):
        self.tool = shutil.which("eververb") or shutil.which("tenjin")
        self.limit, self.held, self.spent, self.calls, self.errors = limit, 0.0, 0.0, 0, Counter()

    def hold(self, usd):
        if not self.tool or self.held + usd > self.limit + 1e-9:
            return False
        self.held += usd
        return True

    def post(self, url, body, cap):
        for _ in range(3):
            run = subprocess.run([self.tool, "pay", url, "-d", json.dumps(body), "--max-price", str(cap), "--yes", "--print-body", "--json"],
                                 capture_output=True, text=True)
            try:
                reply = json.loads(run.stdout)
            except ValueError:
                self.errors[(run.stderr or "no reply").strip()[:120]] += 1
                return {}
            data = reply.get("data") or {}
            if reply.get("ok"):
                self.calls += 1
                self.spent += float((data.get("amountPaid") or {}).get("usd") or 0)
                out = data.get("body")
                return json.loads(out) if isinstance(out, str) else out or {}
            why = json.dumps(reply.get("error"))[:160]
            if "429" not in why:
                break
            time.sleep(3)
        self.errors[why] += 1
        return {}


def places(payer, query, near):
    out = payer.post(ANY + "maps.search", {"query": query, "location": near, "limit": 20}, 0.01).get("output") or {}
    return (out.get("data") or {}).get("items") or []


def locate(payer, address, rows, first):
    """The owner's position: a business in the same building, else a place lookup, else the first results."""
    spots = [x for x in rows if x.get("latitude")]
    street = re.match(r"\s*(\d+\w?\s+\w+)", address)
    same = [x for x in spots if street and re.search(r"\b" + re.escape(street.group(1)) + r"\b", x.get("address") or "", re.I)]
    if same:
        return (same[0]["latitude"], same[0]["longitude"]), "a business in the same building"
    if payer.hold(MAP_USD):
        out = (payer.post(ANY + "maps.place", {"query": address}, 0.005).get("output") or {}).get("data") or {}
        hit = next((x for x in out.get("items") or [out] if x.get("latitude")), None)
        if hit:
            return (hit["latitude"], hit["longitude"]), "the address"
    near = [(x["latitude"], x["longitude"]) for x in first if x.get("latitude")][:5]
    return (tuple(statistics.median(z) for z in zip(*near)) if near else None), "the middle of the first map results, so it is a guess"


def fetch(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "text/html"}), timeout=9) as r:
            if not public(r.geturl()) or "html" not in (r.headers.get("content-type") or "html"):
                return url, "", "not a web page"
            return r.geturl(), r.read(1_500_000).decode("utf-8", "ignore"), ""
    except Exception as e:
        return url, "", str(getattr(e, "code", "") or type(e).__name__)


def text(page):
    page = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?(?:</\1>|\Z)", " ", page)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[/!?a-zA-Z][^>]*>", " ", page)))


def lines(url, body, words):
    spans = []
    for m in lines.price.finditer(body):
        a, b = max(0, m.start() - 110), m.end() + 60
        if not words.search(body[a:b]):
            continue
        if spans and a <= spans[-1][1]:
            spans[-1][1] = b
        else:
            spans.append([a, b])
    return [(url, body[a:b].strip()) for a, b in spans]


lines.price = MONEY


def read_site(shop, words, deadline):
    url, page, shop["read"] = fetch(shop["website"])
    if not page:
        return
    robots = urllib.robotparser.RobotFileParser()
    robots.parse(fetch_text(urljoin(url, "/robots.txt")).splitlines())
    links = {}
    for href, label in re.findall(r"""(?is)<a\b[^>]*href=["']([^"'#]+)[^>]*>(.*?)</a>""", page):
        link = urljoin(url, html.unescape(href)).split("?")[0]
        name = urlparse(link).path + " " + text(label)
        if link.lower().endswith(".pdf") and PRICE_LINK.search(name):
            shop["pdfs"].append(link)
        if host(link) != host(url) or re.search(r"(?i)\.(pdf|jpe?g|png|zip)$", link):
            continue
        links[link] = max(links.get(link, 0), 3 if PRICE_LINK.search(name) else 2 if MAYBE_LINK.search(name) else 1 if words.search(name) else 0)
    pages = [(url, page)]
    for link in sorted((x for x in links if links[x]), key=lambda x: -links[x])[:7]:
        if time.time() < deadline and link.rstrip("/") != url.rstrip("/") and robots.can_fetch(AGENT, link):
            got, body, _ = fetch(link)
            if body:
                pages.append((got, body))
                shop["pdfs"] += [urljoin(got, html.unescape(x)) for x in re.findall(r"""(?i)(?:href|src|data)=["']([^"']+\.pdf)""", body)
                                 if links[link] == 3 or PRICE_LINK.search(x)]
    if robots.can_fetch(AGENT, url):
        shop["read"] = f"{len(pages)} pages"
        shop["lines"] = [x for u, p in pages for x in lines(u, text(p), words)]
        shop["other"] = [] if shop["lines"] else [x for u, p in pages for x in lines(u, text(p), re.compile("."))]
    else:
        shop["read"] = "robots.txt says no"


def fetch_text(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": AGENT}), timeout=6) as r:
            return r.read(200_000).decode("utf-8", "ignore") if "text/plain" in (r.headers.get("content-type") or "") else ""
    except Exception:
        return ""


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--near", action="append", default=[], help="the owner's address first, then other areas")
    p.add_argument("--query", action="append", default=[], help="what a customer types in a map search")
    p.add_argument("--market", action="append", default=[], help="a web search for prices, with the place in it")
    p.add_argument("--row", action="append", default=[], help="for each row of the owner: the words that sellers use for it (a|b)")
    p.add_argument("--percent", action="store_true", help="read also prices such as 2.5%% or one month's rent")
    p.add_argument("--max-spend", type=float, default=0.10, help="US dollars for this run")
    p.add_argument("--out", help="name of the files (nearby, or more with only --market)")
    a = p.parse_args()
    if bool(a.near) != bool(a.query) or not (a.near or a.market):
        p.error("give --near and --query, or only --market for one more web search")
    a.out = a.out or ("nearby" if a.near else "more")
    if a.percent:
        lines.price = SHARE
    words, payer, shops = re.compile("(?i)" + ("|".join(a.row) or ".")), Payer(a.max_spend), {}
    if not payer.tool:
        sys.exit("eververb is not installed: use your own web search")
    jobs = [(q, n) for n in a.near for q in a.query]
    jobs = [j for j in jobs if payer.hold(MAP_USD)]
    asks = [q for q in a.market if payer.hold(EXA_USD)]
    with ThreadPoolExecutor(6) as pool:
        got = list(pool.map(lambda j: places(payer, *j), jobs))
    rows = [x for part in got for x in part]
    home, origin = locate(payer, a.near[0], rows, got[0] if got else []) if a.near else (None, None)
    for r in rows:
        site = re.sub(r"\?(?=.*(?:utm_|clid=)).*", "", r.get("website") or "")  # a tracking code can break the page or its robots.txt rule
        street = re.search(r"\d", r.get("address") or "")  # with no address or only a town, the map gives a false place
        far = km(home, (r["latitude"], r["longitude"])) if home and street and r.get("latitude") else None
        own = bool(site) and public(site) and not any(s in host(site) for s in SHARED)
        key = host(site) if own else r.get("placeId") or r["name"]
        old = shops.get(key)
        if old and (far is None or (old["km"] is not None and old["km"] <= far)):
            continue
        shops[key] = {"name": r["name"], "website": site if own else "", "km": far, "rating": r.get("rating"), "reviews": r.get("reviewCount"),
                      "address": r.get("address") or "", "read": "no website of its own", "lines": [], "other": [], "pdfs": [], "by": ""}
    order = sorted(shops.values(), key=lambda s: (s["km"] is None, s["km"] or 0))
    mine = [s for s in order if s["website"]]
    deadline = time.time() + 60
    pool = ThreadPoolExecutor(40)
    wait([pool.submit(read_site, s, words, deadline) for s in mine], timeout=75)
    pool.shutdown(wait=False, cancel_futures=True)

    def read_pdf(job):
        shop, link = job
        out = (payer.post(ANY + "web.scrape", {"url": link}, 0.005).get("output") or {}).get("data") or {}
        got = lines(link, text(out.get("markdown") or out.get("html") or ""), words)
        shop["lines"] += got
        shop["by"] = shop["by"] or ("PDF" if got else "")
        if not got:
            shop["read"] += ", PDF not read: " + link
    pdfs = [(s, x) for s in mine for x in sorted(set(s["pdfs"]), key=lambda x: not PRICE_LINK.search(x))[:2]]
    paid = [j for j in pdfs if public(j[1]) and payer.hold(PDF_USD)]
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(read_pdf, paid))
    for s, x in pdfs[len(paid):]:
        s["read"] += ", PDF not read: " + x
    left = [s for s in mine if not s["lines"] and not re.match(r"40[13]|robots", s["read"])]
    groups = [g for g in (left[i:i + 7] for i in range(0, min(len(left), 35), 7)) if payer.hold(EXA_USD)]

    def ask(group):
        body = {"query": f"{(a.query or [''])[0]} prices fees rates cost", "type": "lite", "numResults": 10,
                "includeDomains": [host(s["website"]) for s in group], "contents": {"text": True}}
        for hit in payer.post(EXA, body, 0.005).get("results") or []:
            for s in group:
                if host(hit["url"]).endswith(host(s["website"])):
                    s["lines"] += lines(hit["url"], re.sub(r"\s+", " ", hit.get("text") or ""), words)
                    s["by"] = "Exa"

    def search(query):
        return payer.post(EXA, {"query": query, "type": "lite", "numResults": 10, "contents": {"text": True}}, 0.005).get("results") or []
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(ask, groups))
        hits = {h["url"]: h for part in pool.map(search, asks) for h in part}
    if not a.near and Path("nearby.csv").exists():  # one more search uses the distances of the first run
        order = [{"address": r["address"], "km": float(r["km"]) if r["km"] else None, "lines": [], "other": []} for r in csv.DictReader(open("nearby.csv", encoding="utf-8"))]
    zones = {}
    for s in order:
        for z in areas(s["address"]) if s["km"] is not None else ():
            zones.setdefault(z, []).append(s["km"])
    priced = [s for s in order if s["lines"]]
    sellers = {host(s["website"]): {**s, "where": f"{s['km']:.1f} km" if s["km"] is not None else "distance unknown"} for s in priced}
    for url, hit in hits.items():
        body = hit.get("text") or ""
        found = lines(url, re.sub(r"\s+", " ", body), words)
        if found and host(url) not in sellers:
            codes = sorted(areas(body))
            far = min((statistics.median(zones[z]) for z in codes if len(zones.get(z, ())) > 1), default=None)  # one wrong address must not place an area
            where = f"about {far:.0f} km" if far is not None else "postal area " + ", ".join(codes[:3]) if codes else "place not known"
            sellers[host(url)] = {"name": (hit.get("title") or host(url))[:80], "km": far, "where": where, "lines": [], "market": True}
        if found and sellers[host(url)].get("market"):
            sellers[host(url)]["lines"] += found
    ranked = sorted(sellers.items(), key=lambda x: (x[1]["km"] is None, x[1]["km"] or 0))
    with open(a.out + ".txt", "w", encoding="utf-8") as f:
        for row in a.row or ["."]:
            f.write(f"\n## {row}\n")
            shown = 0
            for site, s in ranked:
                seen, page, size = set(), "", 0
                for url, part in (x for u, body in s["lines"] for x in lines(u, body, re.compile("(?i)" + row))):
                    if part[40:110] in seen or size >= KEEP or shown >= MOST:
                        continue
                    if not seen:
                        street = (s.get("address") or "").split(",")[0]
                        f.write(f"### {s['where']}" + (f" ({street})" if street else "") + f" | {s['name']}" + (f" | rating {s['rating']} ({s['reviews']})" if s.get("rating") else "") + "\n")
                    seen.add(part[40:110])
                    f.write((f"  {url}\n" if url != page else "") + f"  - {part[:KEEP]}\n")
                    page, size = url, size + len(part)
                shown += bool(seen)
        rest = [s for s in order if s["other"] and not s["lines"]]
        f.write("\n## Amounts with none of your words near them. Some are real price lists\n" if rest else "")
        for s in rest:
            f.write(f"### {'distance unknown' if s['km'] is None else format(s['km'], '.1f') + ' km'} | {s['name']} | {s['other'][0][0]}\n" + "".join(f"  - {part[:200]}\n" for _, part in s["other"][:2]))
    if not a.near:
        print(f"paid ${payer.spent:.4f} for {payer.calls} calls, {len(sellers)} sellers with prices in {a.out}.txt")
        return
    with open(a.out + ".csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["km", "name", "website", "rating", "reviews", "address", "read", "price lines", "found by"])
        for s in order:
            w.writerow([None if s["km"] is None else round(s["km"], 1), s["name"], s["website"], s["rating"], s["reviews"], s["address"], s["read"], len(s["lines"]), s["by"] or "free read"])
    print(f"{len(order)} businesses, {len(mine)} with a website, {len(priced)} with price lines ({sum(s['by'] == 'Exa' for s in priced)} through Exa, {sum(s['by'] == 'PDF' for s in priced)} only in a PDF)")
    if home:
        print(f"distance is measured from {origin}")
    print(f"paid ${payer.spent:.4f} for {payer.calls} calls, of at most ${a.max_spend:g}, {time.time() - START:.0f} seconds, files {a.out}.txt and {a.out}.csv")
    if a.max_spend and len(left) > 7 * len(groups):
        print(f"{len(left) - 7 * len(groups)} sites without a price were not searched (only the 35 nearest are, within the spend limit)")
    for why, n in payer.errors.most_common(3):
        print(f"{n} paid calls failed: {why}")


if __name__ == "__main__":
    main()
    sys.stdout.flush()
    __import__("os")._exit(0)  # a slow website must not hold the process open
