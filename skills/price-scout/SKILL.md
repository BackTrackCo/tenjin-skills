---
name: price-scout
description: Work out what a small service business should charge its customers, from the prices that real competitors near it publish and the owner's own costs. Use when the owner of a business that customers come to (law firm, accountant, clinic, salon, studio, lessons) asks what to charge, whether a rate is too low or too high, how to raise rates, or what others charge for the same job. Not for trades that drive to the customer, such as plumbing or house cleaning, and not for physical products.
---

# Scout prices

Give the owner one price for each service that they can use today, with the local prices behind it.

## 1. The owner's side

Ask in one message for what is missing. If they do not know a number, assume one and say so.

- Each service: what is included, the size in the unit that the trade prices by (rooms, transactions a month), today's price, jobs a month, and the hours of each worker.
- The street address or postal code.
- Monthly costs with staff pay, and what they want to take home.
- Years of experience, rating, and how full the calendar is.

A table with one row for each type of customer or service is the best form. Keep their rows. To split a broad row, or for a law or accounting firm, read [references/client-types.md](references/client-types.md).

## 2. What others charge

One run costs at most $0.10, paid to AnyAPI (map) and Exa (web pages). Get one yes from the owner, then run this in their folder:

```sh
python3 <this skill>/scripts/nearby_prices.py \
  --near "1 S High St, Columbus, OH 43215" --near "German Village, Columbus, OH" --near "Short North, Columbus, OH" \
  --query "hair salon" --query "hair colorist" --query "balayage" --query "haircut" \
  --market "hair salon Columbus Ohio price list balayage" --market "women's haircut Columbus Ohio price" \
  --row "women.*cut|haircut" --row "balayage|highlights" --row "blowout|blow dry"
```

- `--near`: the exact address, then the two neighbourhoods next to it.
- `--query`: four to six names for the trade and its services, as a customer types them in a map.
- `--market`: a web search for each row that brings in the most money.
- `--row`: one for each row of their table, with the words that sellers use for it, not words for the whole trade. For a commission or a percentage, add `--percent`.

`nearby.txt` has one group for each row, with the sellers nearest first. Read all of it, one row at a time. Open the page of each market seller that you count, and check its place and its price of today. If a row has fewer than 5 sellers, run the script again with only `--market` and `--row`, in other words. Look also for a legal limit or a price list from a professional body. A legal limit comes before every rule below.

Without EverVerb, or if the owner says no, use your own web search. It is slower and gives no distances.

## 3. Which prices count

Go through every seller of a row, also after you have five. Count each one that does the same job for the same kind of customer, near enough to compete.

- **Same job.** Same size and scope: for 5 employees, the price for 5, not the smallest plan. A plan with another main service in it is another job. Add a listed extra that the owner's job includes. Leave out a seller with no size if 3 others state one.
- **Same kind of seller.** Leave out a seller that gives the customer a part of the work, only fills in forms, or sells itself as the cheap choice. A low price or the word "affordable" is not enough.
- **Its own price, now.** Not a cost guide, a government fee, a discount, or a post more than two years old. Compare with sales tax and outside fees left out.
- **A range** counts at its middle, or at its low end if the row is a simple job or the top is more than double. **A "from" price** counts as it is, with a mark.
- **An hourly rate** is for one person: use the one with the nearest years of experience. From one range for all staff, take the low end for under 5 years and the middle for more. Leave the range out if the top is more than double the low end.

## 4. The price

Put every seller that counts in `prices.csv` (`row,seller,km,price,link,note`), with one line for the owner in each row: seller `me`, today's price (empty for a new business), and the jobs a year in `note`. Work billed by the hour gets one row for each person, such as `Clerk, hourly`, with the hours a year in `note`. Then run:

```sh
python3 <this skill>/scripts/price_rows.py prices.csv
```

It gives the middle price near the owner, the upper price, the price halfway, and a table of the nearest sellers with links. For each row:

1. **New price**: the middle, or today's price if that is higher. With one clear strength, halfway. With two, the upper price. A strength is a rating above most, a full calendar, work that others do not include, or 10 or more years of experience of the person who does most of the hours. For an hourly rate, that is the person of the rate.
2. Say which middle it used, and show the other if it is 10% or more away.
3. With fewer than 3 sellers, say so, and use halfway between their middle and the hours of the job at the new hourly rates.
4. If a price is below the job cost (pay, materials and fees of that job), say that the job does not pay.
5. Round as a customer expects. If the whole bill rises more than 25%, customers with a repeat service pay the first step now and the rest at the next renewal. For more than 50%, new customers also start there, until five of them accept.

Then add up a month at the new prices, less the costs, and compare it with what the owner wants to take home. Say this near the top. If it is too low, say by how much, and what closes the gap: more paid hours can matter more than the price. If it is already enough, a rise is a choice. The owner's costs do not raise a price, because customers do not pay for them.

## 5. The answer

Start with a table: their rows, today's price, the middle with the sellers behind it ("5 nearest" or "all 12"), the new price, the change, and the change in income a month. Then, in at most 500 words for an owner with no finance training:

- the table of the nearest sellers that the script wrote, with the links
- what the month leaves, against what they want
- how to use the prices: the date, a short message to customers, and how many customers they can lose before they earn less than today
- the sales tax rule, any outside fee that they pass on, and any legal limit on the price. Look them up, with changes already announced
- what you assumed or could not confirm

End with the date, what the lookups cost, and where `prices.csv` is.

To check again later, read the pages of the same sellers. A new search finds other sellers, so the price moves when the market did not.

## Limits

- The address goes only to the map search of the script. Do not look it up anywhere else, also not to measure a distance. The owner's name, costs, income and customers go in no search.
- Use published prices. Do not contact a competitor, pose as a customer, or suggest agreeing on prices.
- Do not set a price by age, sex, family status, origin or disability. Use the work that comes with it.
- Send nothing to customers and change no listing.
