# Price sources by trade

Prices were checked on 2026-12-29 and can change.

## Two ways to call a paid source

**Tool ids** (`exa-search`, `exa-contents`, `anyapi-upwork-jobs`) run through the EverVerb `request` tool, as SKILL.md says. If a tool id is unknown, call `request({browse: "<what you need>"})`.

**URLs** below are sellers outside the EverVerb catalog. Pay them with `eververb pay` (`tenjin pay` on an older install):

```sh
eververb pay <url> -d '<json>' --quote
eververb pay <url> -d '<json>' --max-price 0.01 --yes --print-body > result.json
```

Quotes and results can be about 90 KB. Save them to a file and read only the fields you need.

`--yes` records that the owner agreed. Ask one time before the first of these calls: name the sellers, the price of each call, and the total for this task. If the owner says no, use web search.

With no EverVerb installed, do the same work with web search and your page reader.

## Things sold online

Use at least two, because each shows a different price.

| Shows | Call | Price |
|---|---|---|
| Etsy asking prices, with the price before a sale | `https://api.getanyapi.com/v1/run/etsy.search` `{"query":"8 oz soy candle handmade"}` | $0.0019 |
| eBay prices that buyers paid, with date and shipping | `https://api.getanyapi.com/v1/run/ebay.sold_listings` `{"query":"handmade 8 oz soy candle"}` | $0.004 |
| About 40 shops on Google Shopping (its links go to Google, so find the shop's own page before you quote one) | `https://x402.orthogonal.com/serper/shopping` `{"q":"handmade 8 oz soy candle"}` | $0.002 |

Read the titles and drop other sizes, multipacks, resold big brands and different products before you take a middle price. Results mix them in. Asking prices do not show what sells. eBay buyers often pay less than buyers in a maker's own shop.

Etsy often refuses a page read, and a failed paid read still costs money. Quote the search result with its link and say that it came from search. Marketplace fees also apply to the shipping that the buyer pays. Get Etsy's fees (listing, transaction, card processing, Offsite Ads) with one `exa-search` limited to `includeDomains: ["etsy.com", "help.etsy.com"]`, because the pages refuse most readers.

## Hair, barbers, nails, skin

Booksy listings with the first three services of each business, their prices and minutes, 20 businesses a call, $0.002. Often only a few rows show the service you need, so use this to add to a web search, not to replace it:

`https://api.companyrecords-api.workers.dev/api/b2b/booksy?category=<category>&regionId=<id>&limit=20`

This is a GET: leave out `-d`. Categories include `hair-salon`, `barber-shop`, `nail-salon`, `skin-care`, `massage`, `brows-lashes`. The region id is the number in a Booksy address for a city or neighborhood, such as `130224` in `booksy.com/en-us/s/hair-salon/130224_downtown` (Austin). Find it with one `exa-search` for the trade and city, with `includeDomains: ["booksy.com"]`. Without a region the results cover the whole country, so do not use them as local prices. Drop businesses of another trade. Pet and home services have few listings in most cities, so search the web for those.

## Freelance and professional work

- Search for the price pages of independents and small firms first. That is what a direct client compares.
- `anyapi-upwork-jobs` ($0.008) shows what clients on Upwork offer now. Those budgets are for a worldwide pool and are often far below direct rates. Use them only if the owner sells there.

## Wages, free

The US hourly mean wage for a job in a metro area helps to price the owner's own time or a hire:

`https://api.bls.gov/publicAPI/v2/timeseries/data/OEUM<area, 7 digits><industry 000000><occupation, 6 digits>03?latest=true`

Example: `OEUM001814000000037201203` is cleaners (37-2012) in Columbus, Ohio (18140). A wage is a cost, not a price to charge.
