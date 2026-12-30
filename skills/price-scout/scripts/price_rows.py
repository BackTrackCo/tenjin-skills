#!/usr/bin/env python3
"""Work out the middle and upper price of each row from the sellers that count.

Usage: price_rows.py prices.csv
Columns: row,seller,km,price,link,note
  - one line for each seller that counts, with what the price includes in note. Leave km empty if you do not know it.
  - one line for the owner in each row: seller "me", today's price (empty if there is none), and the jobs a year in note.

Middle: the median of the 5 nearest sellers (with ties for fifth place). It is the median of all sellers
if fewer than 5 have a distance, or if the highest of the 5 is more than three times the lowest.
Upper: the price that three of four sellers are at or below, but not under the middle.
First step: half of a rise of more than 25%. The jobs that the owner can lose are for the price of now,
and they are right also if the staff cost stays the same.
"""
import csv, math, re, statistics, sys
from pathlib import Path


def number(text):
    found = re.search(r"\d[\d,]*(?:\.\d+)?", text or "")
    return float(found.group().replace(",", "")) if found else None


def work_out(sellers):
    """sellers: (km or None, price). Returns the middle, which one it is, the other one, and the upper price."""
    prices = sorted(p for _, p in sellers)
    placed = sorted((km, p) for km, p in sellers if km is not None)
    near = [p for km, p in placed if len(placed) >= 5 and km <= placed[4][0]]
    every = statistics.median(prices)
    use_near = bool(near) and max(near) <= 3 * min(near)
    middle = statistics.median(near) if use_near else every
    other = every if use_near else statistics.median(near) if near else None
    return middle, "5 nearest" if use_near else "all", other, max(middle, prices[math.ceil(len(prices) * 0.75) - 1])


def main():
    if len(sys.argv) != 2 or sys.argv[1].startswith("-"):
        sys.exit(__doc__)
    rows, me, table = {}, {}, {}
    for n, r in enumerate(csv.DictReader(open(sys.argv[1], encoding="utf-8-sig")), 2):
        price, name = number(r.get("price")), (r.get("seller") or "").strip()
        if name.lower() == "me" and price is None and r.get("row"):  # a new business has no price yet
            rows.setdefault(r["row"], [])
            me[r["row"]] = None, number(r.get("note"))
            continue
        if price is None or not r.get("row"):
            sys.exit(f"line {n}: give a row and a price, or remove the line")
        if re.search(r"\d\s*(/|-|–|to)\s*\$?\d", r["price"]):
            sys.exit(f"line {n}: give one price. For a range, use the rule in the skill. For staff rates, make one row for each person")
        rows.setdefault(r["row"], [])
        if name.lower() == "me":
            me[r["row"]] = price, number(r.get("note"))
        else:
            rows[r["row"]].append((number(r.get("km")), price))
            shop = table.setdefault(name, {"km": number(r.get("km")), "link": r.get("link") or "", "jobs": []})
            shop["jobs"].append(f"{r['row']}: {price:,.0f}" + (f" ({r['note'].strip()})" if (r.get("note") or "").strip() else ""))
            if not shop["link"].startswith("http"):
                sys.exit(f"line {n}: give the link of the page that shows this price")
    for row, sellers in rows.items():
        today, jobs = me.get(row, (None, None))
        print(f"\n{row}: {len(sellers)} sellers" + (f", today {today:g}" if today else ", no price today"))
        if len(sellers) < 3:
            print("  fewer than 3 sellers: search again, then use the rule for few sellers")
        if not sellers:
            continue
        middle, which, other, upper = work_out(sellers)
        print(f"  middle ({which}) {middle:g}" + (f", {'all' if which != 'all' else '5 nearest'} {other:g}" if other else ""))
        for label, new in (("middle", middle), ("halfway", (middle + upper) / 2), ("upper", upper)):
            line, now = f"  {label:8} {new:,.2f}", (new + today) / 2 if today and new > today * 1.25 else new
            if today and new < today * 1.03:
                line += ": keep today's price"
            elif today:
                line += f": {new / today - 1:+.0%}"
                line += f", first step {now:,.2f}" if now != new else ""
                line += f", {(now - today) * jobs / 12:+,.0f} a month now, can lose {math.floor(jobs * (now - today) / now)} of {jobs:g} jobs a year" if jobs else ""
            elif jobs:
                line += f": {new * jobs / 12:,.0f} a month"
            print(line)
    print("\nThe nearest sellers, for the answer:\n\n| Seller | Distance | Prices |\n|---|---|---|")
    for name, shop in sorted(table.items(), key=lambda x: (x[1]["km"] is None, x[1]["km"] or 0))[:8]:
        print(f"| [{name}]({shop['link']}) | {'not known' if shop['km'] is None else format(shop['km'], 'g') + ' km'} | {'. '.join(shop['jobs'])} |")
    found = Path("nearby.txt")
    if found.exists():
        listed = len(set(re.findall(r"(?m)^### [^|]*\| ([^|\n]+)", found.read_text(encoding="utf-8"))))
        print(f"\nnearby.txt has {listed} sellers. If you did not look at each one, do that now.")


if __name__ == "__main__":
    main()
