---
name: price-scout
description: Work out what a small service business should charge its customers, from the owner's own costs and the prices that real local competitors publish. Use when an owner or freelancer who sells a service (cleaning, grooming, repairs, hair, bookkeeping, lessons, design) asks what to charge, whether a rate is too low or too high, how to raise rates, or what others charge for the same job. Not for pricing physical products.
---

# Scout prices

Give the owner one price they can use today, the competitor prices behind it, and the lowest price that still pays them.

## Get the owner's side

You need: the service and its size or unit, the place served, today's price, how many a month, the cost of one job, the total hours it takes (all workers, with travel and admin), and what the owner wants to earn. Read their website or price list first if they have one. They can also give a table, pasted or as a file (CSV, spreadsheet), with a row for each type of customer or service. Take the numbers from it, and say in one line how you read any column that is not clear. Ask for what is missing in one message. If they do not know a number, use a stated assumption and carry on.

Work out the floor: the price at which a realistic month, not a full one, covers all costs, fees, payroll or self-employment tax, and the pay the owner said they want. For hourly work, a realistic month is the hours that are billed and paid, not the hours worked. For several sizes or services, work out a floor for each from its own hours and direct costs, share the common costs by hours, and say how you shared them. If people bill at different rates, weight each hour by its rate. If they did not give a pay goal, leave pay out of the floor and show what the price leaves them each month and per hour instead. An invented salary must not decide the price.

Compare the income that their own numbers give with their pay goal. If the two are far apart, say so near the top, because a wrong cost, unpaid bills or lost hours can matter more than the price.

## Find what others charge

Aim for at least 8 sellers that publish a price for the same kind of job. Search again with other words, nearby towns or a neighbouring size until you have them. Stop when new searches add none, and say how many you found.

1. **Price pages.** Search in the words a customer would use: `<service> <city> <state or province> pricing page <size or unit> price`. Prefer the paid `exa-search` tool with `numResults: 10` and `type: "lite"`: one call often returns several sellers with the price in the text.
2. **Local businesses.** For work done in one area, get 20 nearby businesses with website, rating and review count for about $0.001. The rows are at `data.body.output.data.items` in the saved file. If `eververb` is not found, use `tenjin` with the same words:

   ```sh
   eververb pay https://api.getanyapi.com/v1/run/maps.search \
     -d '{"query":"house cleaning service","location":"Columbus, Ohio","limit":20}' \
     --max-price 0.01 --yes --print-body > places.json
   ```

   Read the websites that step 1 did not find, in parallel, and look for a price, rates or services page. Many publish no price. Keep the rating and review count of each seller you quote.
3. **Hair and beauty, freelance work, wages.** Read [references/sources.md](references/sources.md).
4. **Open each page you will quote.** Use `exa-contents` when your own page reader fails. If a price comes only from a search excerpt, say so.

Keep a price only when you can answer all four: who, for what size or unit, how often or how many, and seen when. Then check:

- **Place.** Many town names repeat. Check the state on the page.
- **Kind of price.** Keep "from" prices, first-visit prices, repeat-customer prices, sale prices and hourly rates apart. Compare like with like.
- **What is in the price.** Note if sales tax and outside charges (court or permit fees, parts, materials) are in it. Compare with the same things in or out, in one currency.
- **Kind of seller.** A franchise counts one time, by its local page. Cost guides, lead sites, national services with a page for every town, businesses that are not open yet, and demo or template sites do not count.

Do not pay for review text or company profiles. They hold no prices for small local firms.

### Paid tools

- **Tool ids** such as `exa-search`: call the EverVerb `request` tool with `{tool: "<id>"}` for a free spec, then run the id in that spec. Get a new spec for every paid run, because an id cannot be used again. If a tool id is unknown, call `request({browse: "<what you need>"})`.
- **URLs**: these sellers are outside the EverVerb catalog. `--yes` records that the owner agreed, so ask one time before the first URL call: name the sellers, the price of each call and the total.
- If the owner says no, or EverVerb is not installed, do the same work with web search and your page reader.

## Set the price

Place the owner inside the competitor range by what a customer can see: scope, speed, years of experience or licence level, rating and number of reviews, insurance, guarantee. A full calendar or a waiting list is a reason to go higher. Never recommend a price below the floor. If the floor is above the range, say plainly that the job does not pay at market price, and say what would have to change: scope, time per job, or type of customer.

## Answer

Lead with the price for each thing they asked about. If they gave a table, or asked about three or more types of customer or service, lead with a table:

- Keep their rows, names, order and numbers. Add these columns: low, middle and high competitor price, how many sellers that is, floor, new price, change in percent, and change in income a month at today's volume. For an hourly row, give rates in the price columns and use the hours in the row for the income. Add a total row for the income.
- Give every row a price. If you found no competitor price for a row, write "none found" there and say what the new price rests on.
- Calculate the columns with a script, not by hand. If they gave a file, also save the result as a new file of the same type beside it. Do not change their file. In the message, show only the columns the owner needs to decide, and point to the file for the rest. Save every competitor price you counted, with its row, link and date, in a second file, or list them under the table.

Then:

- **What others charge**: a table of up to 8 of the closest sellers, with link, what is included, price, kind of price, and rating with review count when you have them. Give the middle price of the rows that compare directly, and how many those are. Put the rest in one sentence.
- **Your floor**: the sum in a few lines, with each assumption marked, how full a month you assumed, and what happens in a slower month.
- **How to use it**: for a business with customers, the new price for them, the date, a short message to send, and how many customers they can lose before they are worse off. If today's price loses money, say that each customer kept at that price costs them. For a new business, the first review date and the sign that says raise it.
- **Check**: anything you could not confirm. Look up the sales tax on this service where the owner works, and any official fee they pass on, with changes already announced for the coming months. If the service is taxed, say so near the price and send them to an accountant.

Write for someone with no finance training, in about 500 words plus the tables. End with the date the prices were read and what the paid lookups cost.

## Limits

- Search only with the service, the place and the size. Keep the owner's name, costs, income and customer list out of every query.
- Use published prices only. Do not contact a competitor, pose as a customer, or suggest agreeing on prices with one.
- Send nothing to customers and change no listing. The owner does that.
