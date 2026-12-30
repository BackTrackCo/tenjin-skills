---
name: price-scout
description: Work out what a small service business should charge its customers, from the owner's own costs and the prices that real local competitors publish. Use when an owner or freelancer who sells a service (cleaning, grooming, repairs, hair, bookkeeping, lessons, design) asks what to charge, whether a rate is too low or too high, how to raise rates, or what others charge for the same job. Not for pricing physical products.
---

# Scout prices

Give the owner one price they can use today, the competitor prices behind it, and the lowest price that still pays them.

## Get the owner's side

You need: the service and its size or unit, the exact place (street address or postal code, and how far customers travel or the owner drives), today's price, how many a month, the cost of one job, the total hours it takes (all workers, with travel and admin), and what the owner wants to earn. Read their website or price list first if they have one. They can also give a table, pasted or as a file (CSV, spreadsheet), with a row for each type of customer or service. Take the numbers from it, and say in one line how you read any column that is not clear. Ask for what is missing in one message. If they do not know a number, use a stated assumption and carry on.

The best evidence is their own records: for the last 10 or so jobs of each type, the hours worked, the amount billed and the amount paid. Ask for it, and use it in place of estimates.

**Types of customer.** One price often covers jobs with very different hours. Split a row when the work differs by a quarter or more, or when the owner asks for more detail. Split by what changes the work, risk or urgency, not by who the person is. The hours and volumes of the new rows must average back to the owner's row. For law, accounting and other professional firms, read [references/client-types.md](references/client-types.md). Do not set a price by age, sex, family status, origin, disability or another ground that the law protects. If the owner asks for one, use the thing it stands for (a pension to divide, not age 60), and tell them why.

Work out the floor: the price at which a realistic month, not a full one, covers all costs, fees, payroll or self-employment tax, and the pay the owner said they want. If customers pay on the day (cleaning, hair, grooming), count all of it as paid and use a slower month's number of jobs. If customers get a bill later (law, accounting), assume that 80% is paid, unless the owner gives a better number. For several sizes or services, work out a floor for each from its own hours and direct costs, share the common costs by hours, and say how you shared them. If people bill at different rates, weight each hour by today's rate. If they did not give a pay goal, leave pay out of the floor and show what the price leaves them each month and per hour instead. An invented salary must not decide the price.

Compare the income that their own numbers give with their pay goal. If the two are far apart, say so near the top, because a wrong cost, unpaid bills or lost hours can matter more than the price.

## Find what others charge

Aim for at least 8 sellers that publish a price for the same kind of job. Search again with other words, nearby towns or a neighbouring size until you have them. Stop when new searches add none, and say how many you found.

1. **Nearby businesses.** For work done in one area, start here with this exact call, because other map tools leave out the website: up to 20 businesses with website, rating, review count and coordinates for about $0.001. Put the street address or postal code in `location`. With only a city, the results spread over the whole city, so say that in the answer. One map search is enough. If the owner works from home, use the postal code or the nearest crossing. The rows are at `data.body.output.data.items` in the saved file. If `eververb` is not found, use `tenjin` with the same words:

   ```sh
   eververb pay https://api.getanyapi.com/v1/run/maps.search \
     -d '{"query":"house cleaning service","location":"1 S High St, Columbus, OH 43215","limit":20}' \
     --max-price 0.01 --yes --print-body > places.json
   ```

2. **Prices on their websites.** Search only those sites, with the full page text, $0.004 a call. Put 7 domains in each call, run up to 3 calls at a time, and leave out shared sites (Facebook, Yelp, booking platforms) and national chains, whose pages for other cities fill the results:

   ```sh
   eververb pay https://api.exa.ai/search \
     -d '{"query":"house cleaning pricing 3 bed 2 bath price","type":"lite","numResults":10,"includeDomains":["example.com","example.org"],"contents":{"text":true}}' \
     --max-price 0.01 --yes --print-body > sites1.json
   ```

   The pages are at `data.body.results`. One file can hold 180,000 characters, so take out the lines with a price by script. Many businesses publish no price. A chain can return a page for another city, and a blog post about usual costs is not the seller's own price: drop both.
3. **The rest of the market.** Run the same call without `includeDomains`, in the words a customer would use: `<service> <city> <state or province> pricing page <size or unit> price`. For work done online, start here. Set the area by how customers choose: a short trip for hair or grooming, the drive area for work at the customer's home, the whole city for a lawyer or accountant. If too few nearby sellers publish a price, go wider and say so. Keep the rating and review count of each seller you quote.
4. **Open each page you will quote.** The full page text from Exa counts as opened. For another page, use `exa-contents` when your own page reader fails. If a price comes only from a search excerpt, say so.

Keep a price only when you can answer all four: who, for what size or unit, how often or how many, and seen when. Then check:

- **Place.** Many town names repeat. Check the state on the page, or on the home or contact page if the price page does not name it.
- **Kind of price.** Keep "from" prices, first-visit prices, repeat-customer prices, sale prices and hourly rates apart. Compare like with like: if a seller lists the owner's frequency, use that price and not the one-time price.
- **What is in the price.** Note if sales tax and outside charges (court or permit fees, parts, materials) are in it. Compare with the same things in or out, in one currency.
- **Kind of seller.** A franchise counts one time, by its local page. Cost guides, lead sites, national services with a page for every town, businesses that are not open yet, and demo or template sites do not count.

Do not pay for review text or company profiles. They hold no prices.

### Paid tools

- **Tool ids** such as `exa-search`: call the EverVerb `request` tool with `{tool: "<id>"}` for a free spec, then run the id in that spec. Get a new spec for every paid run, because an id cannot be used again. If a tool id is unknown, call `request({browse: "<what you need>"})`.
- **URLs**: the calls above go straight to the seller. `--yes` records that the owner agreed, so ask one time before the first URL call: name the sellers, the price of each call and the total.
- If the owner says no, or EverVerb is not installed, do the same work with web search and your page reader.

## Set the price

First choose one position in the market for the whole business. For each row, find the middle price (the median) and the upper price (three of four sellers are at or below it). When a seller publishes a range, use its middle.

| Clear strengths | Price at |
|---|---|
| None known | the middle |
| One | halfway from the middle to the upper price |
| Two or more | the upper price |

A clear strength is 10 or more years of experience, a rating above most nearby sellers with many reviews, a full calendar, or a scope that others do not include. Name the ones you counted. Compare staff rates with the same role, and put support staff and staff with under 5 years at the middle. If today's price is already above the position, keep it, unless the owner loses work on price. Round to a price a customer would expect, such as the nearest $5. If a rise is more than 25%, say so and offer it in two steps, with the first step at or above the floor.

When fewer than 5 sellers publish a price for a row, price it as its hours at the new rates. With no hourly rate to use, take the middle of the sellers you have and say how few they are. If the hours price is above the highest published price for the wider job, bill the row by the hour or cut its scope, and say so. Never recommend a price below the floor. If the floor is above the range, say plainly that the job does not pay at market price, and say what would have to change: scope, time per job, or type of customer.

## Answer

Lead with the price for each thing they asked about. If they gave a table, or asked about three or more types of customer or service, lead with a table:

- Keep their rows, names, order and numbers. Put new rows under the row they split, and give that row the average. Add these columns: low, middle, upper and high competitor price, how many sellers that is, floor, new price, change in percent, and change in income a month at today's volume. For an hourly row, give the rates and the typical bill for its hours, and use the bill for the floor, change and income. Add a total row for the income.
- Give every row a price. If you found no competitor price for a row, write "none found" there and say what the new price rests on.
- Calculate the columns with a script, not by hand. If they gave a file, also save the result as a new file of the same type beside it. Do not change their file. In the message, show only the columns the owner needs to decide, and point to the file for the rest. Save every competitor price you counted, with its row, link and date, in a second file, or list them under the table.

Then:

- **What others charge**: a table of up to 8 of the closest sellers, with link, what is included, price, kind of price, rating with review count, and distance or neighbourhood when you have them. If nearby sellers charge differently from the rest of the city, say so. Give the middle price of the rows that compare directly, and how many those are. Put the rest in one sentence.
- **Your floor**: the sum in a few lines, with each assumption marked, how full a month you assumed, and what happens in a slower month.
- **How to use it**: for a business with customers, the new price for them, the date, a short message to send, and how many customers they can lose before they are worse off. If today's price loses money, say that each customer kept at that price costs them. For a new business, the first review date and the sign that says raise it.
- **Check**: anything you could not confirm. Look up the sales tax on this service where the owner works, and any official fee they pass on, with changes already announced for the coming months. If the service is taxed, say so near the price and send them to an accountant.

Write for someone with no finance training, in about 500 words plus the tables. End with the date the prices were read and what the paid lookups cost.

## Limits

- Search only with the service, the place and the size. The address goes only to the map search. Keep the owner's name, costs, income and customer list out of every query.
- Use published prices only. Do not contact a competitor, pose as a customer, or suggest agreeing on prices with one.
- Send nothing to customers and change no listing. The owner does that.
