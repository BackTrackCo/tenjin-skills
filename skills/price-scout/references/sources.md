# Extra price sources

Prices were checked on 2026-12-29 and can change. SKILL.md says how to call a paid tool and when to ask the owner.

## Hair, barbers, nails, skin

Booksy listings with the first three services of each business, their prices and minutes, 20 businesses a call, $0.002. Often only a few rows show the service you need, so use this to add to the other searches, not to replace them:

```sh
eververb pay 'https://api.companyrecords-api.workers.dev/api/b2b/booksy?category=hair-salon&regionId=130224&limit=20' \
  --max-price 0.01 --yes --print-body > booksy.json
```

Categories include `hair-salon`, `barber-shop`, `nail-salon`, `skin-care`, `massage`, `brows-lashes`. The region id is the number in a Booksy address for a city or neighborhood, such as `130224` in `booksy.com/en-us/s/hair-salon/130224_downtown` (Austin). Find it with one `exa-search` for the trade and city, with `includeDomains: ["booksy.com"]`. Without a region the results cover the whole country, so do not use them as local prices. Drop businesses of another trade.

## Freelance and professional work

- Search for the price pages of independents and small firms first. That is what a direct client compares.
- `anyapi-upwork-jobs` ($0.008) shows what clients on Upwork offer now. Those budgets are for a worldwide pool and are often far below direct rates. Use them only if the owner sells there.

## Wages, free

The US hourly mean wage for a job in a metro area helps to price a hire:

`https://api.bls.gov/publicAPI/v2/timeseries/data/OEUM<area, 7 digits><industry 000000><occupation, 6 digits>03?latest=true`

Example: `OEUM001814000000037201203` is cleaners (37-2012) in Columbus, Ohio (18140). A wage is a cost, not a price to charge.
