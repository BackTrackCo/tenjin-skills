# Types of customer for professional firms

Use these to split a table. Pick the two or three that change the hours most, and keep the result to about 15 new rows. Do not make a row for every combination.

Few firms publish prices at this level. Give the simple type the position price, or today's price if that is higher. Price the others from their hours at the new rates. Mark hours that you assumed, and give the owner a short list of the ones to check.

## What changes the work, for any professional firm

- **How settled it is**: agreed, being negotiated, in dispute.
- **Size and records**: number of accounts, properties or documents, and how complete the papers are.
- **Other side**: none, with a professional, or acting alone.
- **Speed**: normal or urgent.
- **Scope**: the full job, one step only, or a review.
- **Who pays**: the client, an insurer, or a public plan with a fixed rate.
- **New or returning client.**

## Size of the competitor

Larger firms can charge more for the same work. Look up the size of each seller with an hourly rate, for $0.002 each:

```sh
eververb pay https://api.getanyapi.com/v1/run/company_identify.crustdata_v3 \
  -d '{"companyDomain":"example.com"}' --max-price 0.01 --yes --print-body
```

The result is at `data.body.output`. `employeeRange` and `foundedYear` are there for many firms with a LinkedIn page. A firm that is not found is still charged, and is often small, but do not write that as a fact. Add a size column to the competitor table. If at least 5 sellers are in the owner's size range, show their middle price beside the middle of all sellers, and tell the owner which one the new rate is closer to. Do not change the price by size alone. Do not use this for cleaning, grooming or other trades: the data is often missing or wrong.

## Family law

| Split | Usual types | Why the hours change |
|---|---|---|
| Stage | joint or uncontested, agreed terms to write up, negotiated, in court, trial | The largest difference |
| Children | none or adults, parenting agreed, parenting disputed | Schedules, support, reports |
| Property | none, home, pension, business or company shares, property abroad | Disclosure and valuation |
| Income | salary, self-employed or company owner | Work to find the true income |
| Support for a spouse | none or waived, claimed | Length of marriage matters here |
| Conflict and safety | low, high, urgent motion | Court time and short notice |
| Other side | has a lawyer, acts alone | More letters and explanation |
| Scope | full service, limited scope, independent legal advice only | Hours have a limit |

**Age.** Firms talk about "grey divorce" and young couples, but age does not make the work. Use what comes with it:

| The owner says | Use |
|---|---|
| Over 50, long marriage | pension to divide, support for a spouse, adult children, wills to change |
| 30s and 40s | parenting and child support, home with a mortgage |
| Young, short marriage | no children, little property |
| Second marriage | marriage agreement with earlier children or property |

Outside experts (business valuator, pension actuary, appraiser) are a separate cost to the client. Keep them out of the fee and name them.
