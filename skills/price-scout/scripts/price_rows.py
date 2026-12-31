#!/usr/bin/env python3
"""Work out the middle price of each row from the sellers that count.

Usage: price_rows.py prices.csv
Columns: row,seller,km,price,link,note
  - one line for each seller that counts, with what the price includes in note. Leave km empty if you do not know it.
  - one line for the owner in each row: seller "me", today's price (empty if there is none), and the jobs a year in note.

Middle: the median of all sellers of the row. The middle within 5 km is only information.
The range is where it falls 8 times in 10 if chance picks the sellers again.
First step: half of a rise of more than 25%. The jobs that the owner can lose are for the price of now,
and they are right also if the staff cost stays the same.
"""
import csv, math, random, re, statistics, sys
from pathlib import Path


def number(text):
    found = re.search(r"\d[\d,]*(?:\.\d+)?", text or "")
    return float(found.group().replace(",", "")) if found else None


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
            print("  fewer than 3 sellers: search again, or say that the price is weak")
        if not sellers:
            continue
        used = [p for _, p in sellers]
        near = [p for far, p in sellers if far is not None and far <= 5]
        middle = statistics.median(used)
        again = sorted(statistics.median(random.Random(i).choices(used, k=len(used))) for i in range(1000))
        print(f"  the middle is {middle:,.0f}, probably between {again[100]:,.0f} and {again[899]:,.0f}, from {len(used)} sellers"
              + (f" ({len(near)} within 5 km: {statistics.median(near):,.0f})" if len(near) > 2 else ""))
        if not today:
            print(f"  {middle * jobs / 12:,.0f} a month" if jobs else "")
        elif middle < today * 1.03:
            print("  keep today's price")
        else:
            now = (middle + today) / 2 if middle > today * 1.25 else middle
            print(f"  {middle / today - 1:+.0%}" + (f", first step {now:,.2f}" if now != middle else "")
                  + (f", {(now - today) * jobs / 12:+,.0f} a month now, can lose {math.floor(jobs * (now - today) / now)} of {jobs:g} jobs a year" if jobs else ""))
    placed = any(shop["km"] is not None for shop in table.values())
    print(f"\nThe {'nearest sellers' if placed else 'sellers with the most prices (no distances)'}, for the answer:\n\n| Seller | Distance | Prices |\n|---|---|---|")
    for name, shop in sorted(table.items(), key=lambda x: (x[1]["km"] is None, x[1]["km"] or 0, -len(x[1]["jobs"])))[:8]:
        print(f"| [{name}]({shop['link']}) | {'not known' if shop['km'] is None else format(shop['km'], 'g') + ' km'} | {'. '.join(shop['jobs'])} |")
    found = Path("nearby.txt")
    if found.exists():
        listed = len(set(re.findall(r"(?m)^### [^|]*\| ([^|\n]+)", found.read_text(encoding="utf-8"))))
        print(f"\nnearby.txt has {listed} sellers. If you did not look at each one, do that now.")


if __name__ == "__main__":
    main()
