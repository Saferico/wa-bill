# wa-bill

**The WhatsApp cost calculators we could find all estimate a bill you might get. This one audits the bill you already paid.**

Your provider's invoice says **$3,889.20**. Your own webhook log explains **$3,868.17** of it. wa-bill tells you what the other **$21.03** is: the provider fees on top of Meta's rates, the tax you were charged, the volume-tier discount you should have had, the messages missing from your export, and how much of the jump since last month was your traffic rather than Meta's prices.

```
git clone https://github.com/Saferico/wa-bill && cd wa-bill
node bin/wa-bill.js examples/november-usage.csv \
  --compare examples/october-usage.csv \
  --provider twilio --invoice-meta 2704.55 --invoice-total 3889.20 --tax 14
```

Node 18 or newer. No dependencies, nothing to install, no account, no API key, no dashboard. It reads a CSV or a webhook dump you already have and answers with arithmetic you can check by hand.

<img src="https://raw.githubusercontent.com/Saferico/wa-bill/main/docs/demo.gif" alt="wa-bill explaining a month of WhatsApp usage" width="642">

*The recording above was made on 0.1.0 and shows the ledger, the roll-ups and the advice, which are unchanged. The sections added since, provider fees, invoice reconciliation and what changed, are in text below.*

## The gap nobody else closes

A WhatsApp bill is not Meta's rate card. It is Meta's per-message charges, plus volume-tier discounts, plus whatever the Business Solution Provider adds, plus tax, in whatever currency the account is billed in. Every calculator we read in December 2026 stops at an estimate: a volume you type in, priced at Meta's rates plus a plan fee. The person holding the invoice is left to reconcile the rest in a spreadsheet.

So this tool starts at the invoice and works backwards:

```
RECONCILIATION WITH YOUR INVOICE
  Meta charges from this log     $2,699.13
  Twilio fees                      $694.00
  expected before tax            $3,393.13
  tax at 14%                       $475.04
  expected total                 $3,868.17
  the invoice's Meta line            $5.42  vs this log
      about 133 messages at this month's average rate
  invoice                        $3,889.20
  ----------------------------------------
  difference, unexplained           $21.03
    - charges outside this log: messages on another number, another Messaging
      account, or a month the log does not cover
    - provider add-ons: extra numbers, seats, add-on products or a plan
      upgrade the fee model does not include
    - rounding and per-line rounding in the provider's invoice
```

A number with a name is a decision. An unexplained difference is a week of email.

## What it does

- **Reads what you already have.** Webhook status payloads (JSON or NDJSON), a per-message CSV log, or a rolled-up usage export. All three can be mixed in one command.
- **Prices every message on the card that was in effect that day.** The file ships Meta's 1 October 2026 card and the 1 January 2027 card, so a bill that straddles the new year is priced on both, per message. India, Indonesia and Colombia change on 1 January; everything else does not.
- **Applies Meta's volume tiers** for utility and authentication, from your actual charged volume, per market and category, across every number in the portfolio, with the tier boundaries Meta publishes.
- **Adds the provider's fees**, from a shipped file of public list prices (Twilio, 360dialog, Gupshup) or from your own contract, and prices this month's mix on every provider so the comparison is on your traffic, not a hypothetical one.
- **Reconciles the invoice**, in the invoice's currency, with tax, and with the Meta and provider lines if the invoice itemises them.
- **Explains the jump since last month**: what moved, and how much of it was volume, how much was a rate change, and how much was the mix shifting between markets.
- **Applies the rules as written**: delivered only, per category and recipient market, the 1,000 free service messages per number per month with no roll-over, the 7-day free entry point window from an ad and the 72-hour one from a Facebook Page button, utility in the customer window, authentication-international, and the government and non-profit policy.
- **Cross-checks every message against the `billable` flag in Meta's own webhook** and reports disagreements instead of silently trusting either side.

## What it looks like

A shop selling in Egypt, Saudi Arabia, the UAE and (from November) Qatar, from `examples/november-usage.csv`:

```
wa-bill 0.2.0 - WhatsApp bill explainer and invoice auditor
+----------------------------------------------------------------------------+
|  TOTAL BILL   $2,699.13                                                    |
|  November 2026 - 67,400 delivered, 66,400 charged, 1,000 free              |
|  WITH TWILIO FEES   $3,393.13                                              |
|  71,400 messages from customers, never charged                             |
+----------------------------------------------------------------------------+
Input    november-usage.csv (usage-export)
Rates    Meta USD list rates, effective 1 October 2026  data/rates.json
Numbers  +201000000001

BILL LINE BY LINE
  LINE ITEM                            MESSAGES     RATE        COST
  Marketing - Egypt                      33,200   0.0644   $2,138.08
  Marketing - Saudi Arabia                4,400   0.0576     $253.44
  Marketing - United Arab Emirates        2,600   0.0576     $149.76
  Utility - Egypt                        11,500   0.0036      $41.40
  Marketing - Qatar                       1,200   0.0341      $40.92
  Authentication - Egypt                  6,300   0.0036      $22.68
  Utility - Saudi Arabia                  1,500   0.0107      $16.05
  Service - Egypt                         3,900   0.0036      $14.04
  Authentication - Saudi Arabia           1,100   0.0107      $11.77
  Utility - United Arab Emirates            700   0.0157      $10.99
  free: service tier - Service, Egypt     1,000        -       $0.00
  -------------------------------------------------------------------
  TOTAL                                  66,400            $2,699.13
```

Further down the same report:

```
WHAT TO CHANGE
  1. Marketing is 95.7% of the bill
     41,400 charged marketing messages cost $2,582.20 of $2,699.13.
  2. Move "order_dispatched" from marketing to utility  [$304.00]
     5,000 charged sends cost $322.00 at marketing rates. The same sends at
     utility rates cost $18.00. The name suggests order traffic, which Meta
     prices as utility, but only if the template meets its utility criteria:
     check the wording before you recategorise.
  ...
  7. Twilio adds $694.00 to Meta's $2,699.13
     20.5% of what you pay is the provider, not Meta. outbound messages
     (67,400): $337.00; messages from customers (71,400): $357.00. This is the
     part a Meta-only calculator cannot see.
  8. The bill moved $784.06 since 2026-10
     $1,915.07 to $2,699.13: $743.14 from volume, $40.92 from the mix. The
     biggest single mover is marketing to Egypt: $566.72 (24,400 to 33,200
     charged messages).
```

And the month-over-month section, which is the answer to "why did it jump":

```
WHAT CHANGED SINCE 2026-10
  LINE                               BEFORE      NOW       CHANGE  WHY
  marketing - Egypt                  24,400   33,200      $566.72  volume
  marketing - United Arab Emirates    1,250    2,600       $77.76  volume
  marketing - Saudi Arabia            3,100    4,400       $74.88  volume
  marketing - Qatar                       0    1,200       $40.92  new
  utility - Egypt                     8,700   11,500       $10.08  volume
  utility - Saudi Arabia              1,100    1,500        $4.28  volume

  total change                  $784.06
  from volume                   $743.14
  from rates                      $0.00
  from the mix                   $40.92
```

When volume earns a discount, the ladder shows up in the ledger and in its own section:

```
BILL LINE BY LINE
  LINE ITEM                      MESSAGES     RATE        COST
  Utility - Egypt                 100,000   0.0036     $360.00
  Utility - Egypt (tier 2, -5%)    50,000   0.0034     $170.00

VOLUME TIERS
  MARKET - CATEGORY    CHARGED     TIER      SAVED
  Egypt utility        150,000      -5%     $10.00
  total                                     $10.00
```

## Why this, and not a calculator

Read on 30 December 2026. All six are useful; none of them does the job of explaining an invoice that has already been issued.

| Tool | What it actually does | What it leaves you to do |
| --- | --- | --- |
| [Meta's pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) | The rules and the rate cards: 47 markets, volume tiers, FEP, free tier, auth-international | Read 47 rows by hand and apply them to a log |
| [360dialog's calculator](https://360dialog.com/pricing-calculator-whatsapp-api) | Sliders by category and country, EUR/USD, a plan fee, and a compare mode where you type your provider's rates | Forecast a month you have not sent yet |
| [Twilio's pricing page](https://www.twilio.com/en-us/whatsapp/pricing) | Pass-through of Meta's fees plus $0.005 per message in or out and $0.001 per failed message | Work out what those per-message fees did to last month's invoice |
| [Infobip's pricing page](https://www.infobip.com/whatsapp-business/pricing) | One all-in indicative price per message by country and category | Separate Meta's part from Infobip's |
| [Wati's calculator](https://www.wati.io/whatsapp-business-api-pricing-calculator/) | Conversation sliders, and a description of the conversation model Meta retired on 1 July 2025 ("the first 1,000 conversations each month are free") | Everything: the model it prices is out of date |
| [respond.io's calculator](https://respond.io/whatsapp-pricing-calculator) | Sliders by category, plan-based pricing, and the clearest write-up of the FEP and 72-hour Page-button window | Reconcile an invoice, or see a month-over-month change |
| [formbeep's calculator](https://formbeep.com/whatsapp-api-pricing/) | A per-country table with a "now" and "from 1 Jan 2027" toggle, plus a provider fee on top | Anything about a bill you already have |

The pattern: they all take a volume you type in and produce a number. wa-bill takes a log you already have and a bill you already received, and produces the difference, line by line, with the reasons ranked.

Four things follow from that. As far as their own pages show, none of the tools above does any of them:

1. **It reconciles.** Invoice total, Meta line, provider line, tax, currency, and a named residual.
2. **It prices the day, not the month.** Rate cards change on the 1st of a quarter; a bill that straddles the change is priced per message on the card in effect.
3. **It applies the tier ladder to real charged volume**, including the rule that free-entry-point messages do not count toward tiers.
4. **It attributes the change** between two months to volume, rate and mix.

## The pricing model, as Meta states it

The rules below are the ones wa-bill implements. Source: [Pricing on the WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing), its [volume tiers](https://developers.facebook.com/docs/whatsapp/pricing/volume-tiers) page and the USD rate card with volume tiers, read on 30 December 2026.

**Charged per delivered message.** Meta charges when a message is delivered, not when it is sent. A message that only reaches `sent`, or that fails, costs nothing to Meta. wa-bill counts `delivered` and `read` and nothing else, and warns when part of a log never got further than `sent`.

**Price = category x market.** The category is marketing, utility, authentication, service or Meta Business Agent. The market comes from the recipient's country calling code, not from where your business is registered: an Egyptian business sending to a Saudi number pays the Saudi rate. Countries Meta does not name are billed at their regional rate, and anything outside the named regions at the `Other` rate.

**Messages from customers are never charged.** Inbound messages are counted in the report and priced at zero, whatever the volume. Your provider may still charge for them, which is why the provider fee model has an inbound line.

**The first 1,000 service messages each month are free, per business phone number.** They do not roll over. The counter resets at 00:00 in your Messaging account's timezone, so `--timezone` matters: a message at 23:30 UTC on 31 October is already November in Cairo. From the 1,001st delivered service message, each one is charged at the service rate for its market.

**Volume tiers, for utility and authentication only.** Rates fall in steps as a market-category passes thresholds, and each step's rate applies only to the messages inside that step. The count is monthly, resets on the 1st, and accrues across every Messaging account in the business portfolio, so a second number sending to the same market moves you up the ladder sooner. Only messages that are charged count: utility or authentication sent inside a free entry point window does not. Authentication-international has its own ladder. The shipped file carries Meta's full USD ladder for all 47 markets: 672 tier rates, checked against the card.

**The free entry point window.** If a customer messages you from a click-to-WhatsApp ad, your reply within the 24-hour customer service window opens a window in which marketing, utility, authentication and service messages to that person are free. Meta's own pages disagree on the length: its developer docs say up to 7 days, its business site says 72 hours. The tool prices 7 days by default, says which figure it used, and takes `--fep-days 3` when you want the shorter one. A referral from a Facebook Page button is different: that one is 72 hours, priced from the `source_type` on the referral.

**Utility templates inside the customer window.** Free from 1 July 2025, charged again from 1 October 2026. Utility outside the window was always charged.

**Service messages.** Free from 1 November 2024, charged again from 1 October 2026, above the free tier. Before 1 October 2026 the tool prices them at zero and says why, so a September log is not overcharged.

**Government and non-profit policy.** Eligible governments and non-profits keep service messages free beyond the free tier until 31 December 2027. Meta marks those messages with `subtype: "paid_exempt"`; the tool prices them at zero and says so.

**Authentication-international.** Some markets have a higher authentication rate for businesses located elsewhere. Pass your own market and the tool prices it the way Meta does:

```
wa-bill examples/october-usage.csv --home-market EG
```

That moves authentication sent to Saudi numbers from 0.0107 to 0.0598, the authentication-international rate for Saudi Arabia. Your own market keeps the normal authentication rate.

**Not implemented: Meta Business Agent.** Those messages are priced per token, not per message. They are counted and set aside rather than priced.

## Input formats

Anything you feed it is detected from the content. All three shapes can be mixed in one command.

**1. Webhook payloads.** One payload, an array of them, or NDJSON with one per line. Point it at whatever your endpoint logs.

```json
{"object":"whatsapp_business_account","entry":[{"id":"WABA","changes":[{"field":"messages","value":{
  "messaging_product":"whatsapp",
  "metadata":{"display_phone_number":"201000000001","phone_number_id":"PN"},
  "statuses":[{"id":"wamid.1","status":"delivered","timestamp":"1790000000","recipient_id":"201234567890",
    "conversation":{"id":"c1","origin":{"type":"marketing"}},
    "pricing":{"billable":true,"pricing_model":"PMP","type":"regular","category":"marketing"}}]}}]}]}
```

Inbound messages in the same payload are counted and never charged. The `referral` object on an inbound message is what opens an ad window, and its `source_type` (`ad` or `post`) decides whether the window is 7 days or 72 hours.

**2. A per-message CSV log.** One row per message or status. Column names are matched loosely: `timestamp`/`time`/`sent_at`, `recipient`/`to`/`wa_id`, `category`/`pricing_category`, `status`, `message_id`/`wamid`, `pricing_type`, `subtype`, `billable`, `business_phone`, `template`, `direction`, `origin`, `referral_source`/`source_type`.

```csv
timestamp,recipient,status,category,message_id,pricing_type,business_phone,template,direction
1790000000,201234567890,delivered,marketing,w1,regular,201000000001,promo_autumn,out
```

**3. A usage export.** One row per market, category and template, with counts. Useful when all you have is a month's roll-up.

```csv
month,category,market,count,template,business_phone,direction
2026-11,marketing,EG,26000,promo_black_friday,+201000000001,out
2026-11,,EG,58000,,+201000000001,in
```

A usage export has no per-message timestamps, so customer windows and ad windows cannot be inferred, the free tier is applied in row order, and the report says so.

## Options

| Option | What it does |
| --- | --- |
| `--rates <file>` | Rate table to use. Default `data/rates.json`. |
| `--month <YYYY-MM>` | Count only that month. |
| `--business <phone>` | Count only that business phone number. |
| `--timezone <tz>` | Month boundaries and the free tier reset. Default `UTC`. Use your Messaging account timezone. |
| `--home-market <ISO>` | Your primary business market, for authentication-international pricing. |
| `--no-tiers` | Price utility and authentication at list rates, ignoring volume tiers. |
| `--fep-days <n>` | Length of a free entry point window opened from an ad. Default 7; Meta's business site says 3. |
| `--provider <name>` | Add a provider's fees: `twilio`, `360dialog`, `gupshup`, `meta-direct`. |
| `--provider-file <file>` | Your own provider fees, in the shape of `data/providers.json`. |
| `--compare-providers` | Price this month on every provider in the file. |
| `--invoice-total <amt>` | The total on the invoice you received. |
| `--invoice-meta <amt>` | The Meta line on that invoice, if it itemises one. |
| `--invoice-provider <amt>` | The provider line on that invoice, if it itemises one. |
| `--invoice-currency <ISO>` | The invoice currency. Default: the rate card currency. |
| `--fx <rate>` | Units of invoice currency per 1 unit of the rate card currency. |
| `--tax <pct>` | Tax rate on the invoice, such as 14. |
| `--compare <file>` | Another month's log: what changed, and why. |
| `--json` | Machine-readable output. |
| `--out <file>` | Write the report to a file. |
| `--no-advice` | Skip the "what to change" section. |
| `-h`, `--help` | Usage. |
| `-v`, `--version` | Version. |

No input file, or `-`, reads stdin: `cat webhooks.ndjson | wa-bill --json`.

To get the command on your path, run `npm link` once.

## The rate file

`data/rates.json` is plain JSON, and it is meant to be edited. Meta can change rates on the 1st of any quarter, so the numbers in this repository will go stale. **Check the current card before you trust a bill from it:** [Meta's pricing page](https://developers.facebook.com/docs/whatsapp/pricing), which links the USD, AED, SAR and other rate cards as CSV and PDF, plus the interactive rates at [business.whatsapp.com/products/platform-pricing](https://business.whatsapp.com/products/platform-pricing).

The file has three parts:

- **`markets`**: Meta's 1 October 2026 card, all 47 markets in USD, each with its country codes, calling codes, a rate per category, the authentication-international rate where Meta publishes one, and the volume-tier ladder for utility and authentication.
- **`cards`**: later cards, each listing only the markets whose rates change. The file ships the 1 January 2027 card: India, Indonesia and Colombia in USD. A bill is priced per message on the card in effect on the day it was delivered, so a December-to-January bill uses both.
- **`rules`**: the numbers that are not rates: the free tier size, the dates service and in-window utility started being charged, the window lengths, and the end of the government policy. Change them the same way if Meta moves a date.

```json
"Egypt": {
  "countries": ["EG"],
  "callingCodes": ["20"],
  "rates": { "marketing": 0.0644, "utility": 0.0036, "authentication": 0.0036, "service": 0.0036 },
  "authInternational": 0.065,
  "tiers": {
    "utility": [
      { "upTo": 100000, "rate": 0.0036, "discountPct": 0 },
      { "upTo": 1000000, "rate": 0.0034, "discountPct": 5 },
      { "upTo": 4500000, "rate": 0.0032, "discountPct": 10 },
      { "upTo": 40000000, "rate": 0.0031, "discountPct": 15 },
      { "upTo": 80000000, "rate": 0.0029, "discountPct": 20 },
      { "upTo": null, "rate": 0.0027, "discountPct": 25 }
    ]
  }
}
```

Three things worth knowing about the shipped numbers:

- The list rates were checked on 30 December 2026 against Meta's USD list-rates card and against an independent mirror. The two agree on every rate both publish.
- The tier ladders come from Meta's USD rate card with volume tiers: 672 tier rows across 47 markets, three ladders each where Meta publishes an international rate. The test suite checks that each ladder starts at the card's list rate, that its bounds ascend, and that the last tier is open-ended.
- The 1 January 2027 card changes Colombia, India and Indonesia in USD. It does not carry tier rates for those three markets, so the tool prices them at list rate, which is the upper bound, and says so in the report.

Rates are USD. If your Messaging account is billed in AED or SAR, copy the rates from that card into the same file; nothing else changes.

## The provider file

`data/providers.json` holds what each Business Solution Provider adds to Meta's rates. Every entry carries its source URL and the date it was read, because these are list prices that change without notice.

```json
"twilio": {
  "name": "Twilio",
  "modelled": true,
  "perMessageOut": 0.005,
  "perMessageIn": 0.005,
  "perFailedMessage": 0.001,
  "monthlyPerNumber": 0,
  "marketingSurchargePct": 0,
  "source": "https://www.twilio.com/en-us/whatsapp/pricing",
  "note": "Twilio passes Meta's per-message fees through and adds $0.005 per message, inbound or outbound, plus $0.001 for a message that ends in status Failed."
}
```

A provider you are actually on, with a negotiated rate, belongs in your own file: copy `data/providers.json`, change the numbers, pass `--provider-file`. Providers that price a monthly plan rather than a per-message fee (Infobip, Wati, respond.io) are in the file as `"modelled": false` with the reason, so the comparison can say what it is not covering instead of pretending.

## Output for scripts

`--json` gives the whole model: `totals`, the `lines` ledger, `byCategory`, `byMarket`, `byTemplate`, `volumeTiers`, `freeTier` per business number and month, `freeReasons` with what each free message would have cost, `provider` with its itemised fees, `reconciliation` with the invoice difference, `comparison` with the month-over-month decomposition, `findings` with a `savingMicros` where there is one, `projection`, and `warnings`.

Money is integer micro-dollars (`costMicros`) alongside a decimal (`cost`), so a rate times a count never drifts through float rounding. `$1,915.07` is `1915070000`.

```json
{
  "totals": { "delivered": 50000, "charged": 49000, "free": 1000, "costMicros": 1915070000, "invoiceMicros": 2472470000 },
  "volumeTiers": [
    { "month": "2026-11", "market": "Egypt", "category": "utility", "charged": 150000,
      "listCostMicros": 540000000, "costMicros": 530000000, "savedMicros": 10000000, "discountPct": 5 }
  ],
  "provider": { "name": "Twilio", "totalMicros": 557400000, "invoiceMicros": 2472470000 },
  "reconciliation": { "status": "invoice-higher", "expectedMicros": 3868170000, "invoiceMicros": 3889200000,
                      "differenceMicros": 21030000 },
  "comparison": { "deltaMicros": 784060000, "effects": { "volumeMicros": 743140000, "rateMicros": 0, "otherMicros": 40920000 } }
}
```

## What it will not tell you

- **Whether a template really qualifies as utility.** The tool points at marketing templates whose names look transactional and prices the difference. Meta decides the category when you submit the template, so check the wording before you recategorise.
- **What a plan-priced provider costs.** Infobip, Wati and respond.io price seats and contacts, not messages; their rows in the comparison say so rather than guessing.
- **The exact tax and FX on your invoice.** Pass them (`--tax`, `--fx`); the tool will not infer them from the total, because a residual that is assumed away is not an audit.
- **Which messages were free because of an ad**, if your log does not carry `referral` on inbound messages. The report says so instead of guessing.
- **Meta Business Agent charges.** Priced per token, not per message. Counted and set aside.
- **Your invoice total to the cent**, when the invoice carries charges the log cannot see. That is the point: it names them instead of hiding them.

## Tests

```
npm test
```

130 tests, no dependencies, `node --test`.

The core is a hand-computed bill. `test/fixtures/october.ndjson` is a month of webhook payloads, and `test/fixtures/october.expected.json` holds the expected bill with the arithmetic written out line by line, including the 1,000 free service messages, the 6 messages inside an ad window, the one that arrived after the window closed, and the message that arrived three times as sent, delivered and read. If the rules engine and the rate file disagree with that file, the test fails.

Around it: the tier ladder (boundaries, monthly reset, portfolio accrual, free messages not counting, the international ladder, a card without tiers), the dated cards (October against January, a bill that straddles them, a market Meta did not change), the provider fees (Twilio per message and per failure, 360dialog's plan fee and marketing surcharge, a custom contract), the invoice (match, gap, currency, tax, missing FX), the month comparison (volume, rate, mix, and the three adding up to the change), the rules added after October (`paid_exempt`, the 72-hour Page-button window, `free_entry_point`), the three input formats, the CLI, the rate file's integrity, and the report layout: no line wider than 78 columns with every section switched on, and the headline box padded to the column.

## License

MIT. Copyright Talkixa.
