---
name: price-scout
description: Work out what a small service business should charge, from the prices that real competitors near it publish. Use when the owner of a business that customers come to (law firm, accountant, clinic, salon, studio, lessons) asks what to charge, if a rate is too low or too high, or what others charge. Not for trades that drive to the customer or for physical products.
---

# Scout prices

Give the owner one price for each service that they can use today, with the local prices behind it.

## 1. Ask once for what is missing

Each service with its size, today's price (or past quotes) and jobs a month. The address, the monthly costs, the income that they want, and years of experience. Assume what they do not know, and say so, but never assume costs or income. For a law or accounting firm, or to split a broad row, read [references/client-types.md](references/client-types.md).

## 2. Find what others charge

This costs at most $0.10 with one more search, paid to AnyAPI (map) and Exa (web pages). Get one yes from the owner, then run this in their folder. `--help` explains each flag.

```sh
python3 <this skill>/scripts/nearby_prices.py \
  --near "1 S High St, Columbus, OH 43215" --near "German Village, Columbus, OH" --near "Short North, Columbus, OH" \
  --query "hair salon" --query "hair colorist" --query "balayage" --query "haircut" \
  --market "hair salon Columbus Ohio price list balayage" --market "women's haircut Columbus Ohio price" \
  --row "women.*cut|haircut" --row "balayage|highlights" --row "blowout|blow dry"
```

Go through every seller in `nearby.txt`. Open the page of each market seller that you count. If a row has fewer than 5, run it again with only `--market` and `--row`, in other words.

Without EverVerb, or if the owner says no, use your own web search.

## 3. Count the sellers that do the same job

Same size and scope, same kind of customer, same kind of business. Leave out cost guides, discounts, old posts, and sellers that do only a part of the work. Compare without sales tax and outside fees. A range counts at its middle, and a "from" price as it is, with a mark. An hourly rate is for one person: use the one with the nearest years of experience.

## 4. Work out the price

Put the sellers that count in `prices.csv` (`row,seller,km,price,link,note`), with one line for the owner in each row: seller `me`, today's price, and the jobs a year in `note`. Work billed by the hour gets one row for each person. Then run `python3 <this skill>/scripts/price_rows.py prices.csv`.

- **New price**: the middle, or today's price if that is higher.
- If today's price is far above the middle, say so.
- If a price rises more than 25%, take the first step now and the rest on a date that you name.

## 5. Answer

Start with a table: today's price, the middle with its probable range and number of sellers, the new price, and the change in income a month. Say what the month leaves after costs, against what they want. Then, in at most 500 words: the table of the nearest sellers with links, the start date with a short message to customers, how many customers they can lose, the tax and legal rules that matter, and what you assumed. End with the date and what the lookups cost.

## Limits

- The address goes only to the map search of the script. The owner's name, costs, income and customers go in no search.
- Do not contact a competitor, pose as a customer, or suggest agreeing on prices.
- Do not set a price by age, sex, family status, origin or disability.
- Send nothing to customers and change no listing.
