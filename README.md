# wa-bill

**Your WhatsApp bill, line by line.** Since 1 October 2026 Meta charges for service messages again above 1,000 a month, and for utility templates sent inside the 24-hour window. If your bill jumped and nobody can say which line did it, run this on last month's log.

```
git clone https://github.com/Saferico/wa-bill && cd wa-bill && node bin/wa-bill.js examples/october-usage.csv
```

Node 18 or newer. No dependencies, nothing to install.

<img src="https://raw.githubusercontent.com/Saferico/wa-bill/main/docs/demo.gif" alt="wa-bill explaining a month of WhatsApp usage" width="642">

## What it does

- Reads webhook status payloads, a per-message CSV log, or a rolled-up usage export.
- Applies Meta's rules as written: delivered only, per category, per recipient market, 1,000 free service messages per business number per month with no roll-over, the 7-day ad window, and the 1 October 2026 changes.
- Shows the bill line by line, then by category and by market.
- Says what to change: the category eating the bill, marketing templates that look like they belong in utility and what that would save, how far over the free tier you are, and next month at the same volume.
- Cross-checks every message against the `billable` flag in Meta's own webhook and flags disagreements.

## What it looks like

A shop selling in Egypt, Saudi Arabia and the UAE, October 2026, from `examples/october-usage.csv`:

```
wa-bill 0.1.0 - WhatsApp Cloud API bill explainer
+----------------------------------------------------------------------------+
|  TOTAL BILL   $1,915.07                                                    |
|  October 2026 - 50,000 delivered, 49,000 charged, 1,000 free               |
|  61,480 messages from customers, never charged                             |
+----------------------------------------------------------------------------+
Input    october-usage.csv (usage-export)
Rates    Meta USD list rates, effective 1 October 2026  data/rates.json
Numbers  +201000000001

BILL LINE BY LINE
  LINE ITEM                            MESSAGES     RATE        COST
  Marketing - Egypt                      24,400   0.0644   $1,571.36
  Marketing - Saudi Arabia                3,100   0.0576     $178.56
  Marketing - United Arab Emirates        1,250   0.0576      $72.00
  Utility - Egypt                         8,700   0.0036      $31.32
  Authentication - Egypt                  5,800   0.0036      $20.88
  Utility - Saudi Arabia                  1,100   0.0107      $11.77
  Service - Egypt                         3,250   0.0036      $11.70
  Authentication - Saudi Arabia             900   0.0107       $9.63
  Utility - United Arab Emirates            500   0.0157       $7.85
  free: service tier - Service, Egypt     1,000        -       $0.00
  -------------------------------------------------------------------
  TOTAL                                  49,000            $1,915.07

BY CATEGORY
  CATEGORY        DELIVERED   CHARGED    FREE        COST   SHARE
  marketing          28,750    28,750       0   $1,821.92   95.1%
  utility            10,300    10,300       0      $50.94    2.7%
  authentication      6,700     6,700       0      $30.51    1.6%
  service             4,250     3,250   1,000      $11.70    0.6%
```

Further down the same report:

```
WHAT TO CHANGE
  1. Marketing is 95.1% of the bill
     28,750 charged marketing messages cost $1,821.92 of $1,915.07.
  2. Move "order_dispatched" from marketing to utility  [$255.36]
     4,200 charged sends cost $270.48 at marketing rates. The same sends at
     utility rates cost $15.12. The name suggests order traffic, which Meta
     prices as utility, but only if the template meets its utility criteria:
     check the wording before you recategorise.
  3. "promo_black_friday" is your most expensive campaign
     22,750 sends to Egypt, Saudi Arabia, United Arab Emirates cost $1,435.52.
     This is genuine promotional traffic, so the lever is reach and frequency,
     not category.
  4. Service messages are 3,250 over the free tier on +201000000001  [$11.70]
     You used all 1,000 free service messages in October 2026 and paid for
     3,250 more (about $11.70). The tier resets on the 1st and unused messages
     do not roll over, so the only ways down are fewer non-template replies or
     more of that traffic inside an ad window.
  5. No ad window was detected in this log
     If customers reach you from click-to-WhatsApp ads, replying within the
     24-hour window opens 7 days of free marketing, utility, authentication
     and service messages to that person. The log carries no ad referral
     markers, so nothing was priced that way. Include them (the webhook
     referral object) to see the saving.
  6. Check whether authentication is billed at the international rate
     Meta charges more for authentication when your business is not in the
     recipient's market: Egypt 0.0650 instead of 0.0036, Saudi Arabia 0.0598
     instead of 0.0107. Your authentication line is $30.51 at local rates.
     Pass --home-market with your own country code to price it the way Meta
     does.
```

<details>
<summary>The complete report, verbatim</summary>

```
wa-bill 0.1.0 - WhatsApp Cloud API bill explainer
+----------------------------------------------------------------------------+
|  TOTAL BILL   $1,915.07                                                    |
|  October 2026 - 50,000 delivered, 49,000 charged, 1,000 free               |
|  61,480 messages from customers, never charged                             |
+----------------------------------------------------------------------------+
Input    october-usage.csv (usage-export)
Rates    Meta USD list rates, effective 1 October 2026  data/rates.json
Numbers  +201000000001

BILL LINE BY LINE
  LINE ITEM                            MESSAGES     RATE        COST
  Marketing - Egypt                      24,400   0.0644   $1,571.36
  Marketing - Saudi Arabia                3,100   0.0576     $178.56
  Marketing - United Arab Emirates        1,250   0.0576      $72.00
  Utility - Egypt                         8,700   0.0036      $31.32
  Authentication - Egypt                  5,800   0.0036      $20.88
  Utility - Saudi Arabia                  1,100   0.0107      $11.77
  Service - Egypt                         3,250   0.0036      $11.70
  Authentication - Saudi Arabia             900   0.0107       $9.63
  Utility - United Arab Emirates            500   0.0157       $7.85
  free: service tier - Service, Egypt     1,000        -       $0.00
  -------------------------------------------------------------------
  TOTAL                                  49,000            $1,915.07

BY CATEGORY
  CATEGORY        DELIVERED   CHARGED    FREE        COST   SHARE
  marketing          28,750    28,750       0   $1,821.92   95.1%
  utility            10,300    10,300       0      $50.94    2.7%
  authentication      6,700     6,700       0      $30.51    1.6%
  service             4,250     3,250   1,000      $11.70    0.6%

BY MARKET
  MARKET                DELIVERED   CHARGED        COST   SHARE
  Egypt                    43,150    42,150   $1,635.26   85.4%
  Saudi Arabia              5,100     5,100     $199.96   10.4%
  United Arab Emirates      1,750     1,750      $79.85    4.2%

WHY SOME MESSAGES WERE FREE
  REASON                    MESSAGES  WOULD HAVE COST
  service tier (service)       1,000            $3.60

WHAT TO CHANGE
  1. Marketing is 95.1% of the bill
     28,750 charged marketing messages cost $1,821.92 of $1,915.07.
  2. Move "order_dispatched" from marketing to utility  [$255.36]
     4,200 charged sends cost $270.48 at marketing rates. The same sends at
     utility rates cost $15.12. The name suggests order traffic, which Meta
     prices as utility, but only if the template meets its utility criteria:
     check the wording before you recategorise.
  3. "promo_black_friday" is your most expensive campaign
     22,750 sends to Egypt, Saudi Arabia, United Arab Emirates cost $1,435.52.
     This is genuine promotional traffic, so the lever is reach and frequency,
     not category.
  4. Service messages are 3,250 over the free tier on +201000000001  [$11.70]
     You used all 1,000 free service messages in October 2026 and paid for
     3,250 more (about $11.70). The tier resets on the 1st and unused messages
     do not roll over, so the only ways down are fewer non-template replies or
     more of that traffic inside an ad window.
  5. No ad window was detected in this log
     If customers reach you from click-to-WhatsApp ads, replying within the
     24-hour window opens 7 days of free marketing, utility, authentication
     and service messages to that person. The log carries no ad referral
     markers, so nothing was priced that way. Include them (the webhook
     referral object) to see the saving.
  6. Check whether authentication is billed at the international rate
     Meta charges more for authentication when your business is not in the
     recipient's market: Egypt 0.0650 instead of 0.0036, Saudi Arabia 0.0598
     instead of 0.0107. Your authentication line is $30.51 at local rates.
     Pass --home-market with your own country code to price it the way Meta
     does.

NEXT MONTH AT THE SAME VOLUME
  projected bill                    $1,915.07
  with the reclassification above    $1,659.71
  cost per delivered message          $0.0383
  cost per 1,000 messages              $38.30
  - Same volume and mix as this month, at the rates in the rate file.
  - The free tier of 1,000 service messages resets, so any service overage
    repeats.
  - No new campaigns, no price change from Meta.

Rates are Meta's published per-message rates, effective 2026-10-01. Check the
current card before you rely on these numbers:
  https://developers.facebook.com/docs/whatsapp/pricing
  Next card 2027-01-01: India, Indonesia and Colombia only. No change for
  Egypt, Saudi Arabia or the UAE.
```

</details>

## The pricing model, as Meta states it

The rules below are the ones wa-bill implements. Source: [Pricing on the WhatsApp Business Platform](https://developers.facebook.com/docs/whatsapp/pricing) and its [rate cards](https://developers.facebook.com/docs/whatsapp/pricing#rate-cards-and-volume-tiers), read on 30 December 2026.

**Charged per delivered message.** Meta charges when a message is delivered, not when it is sent. A message that only reaches `sent`, or that fails, costs nothing. wa-bill counts `delivered` and `read` and nothing else, and warns when part of a log never got further than `sent`.

**Price = category x market.** The category is marketing, utility, authentication or service. The market comes from the recipient's country calling code, not from where your business is registered: an Egyptian business sending to a Saudi number pays the Saudi rate. Countries Meta does not name are billed at their regional rate, and anything outside the named regions at the `Other` rate.

**Messages from customers are never charged.** Inbound messages are counted in the report and priced at zero, whatever the volume.

**The first 1,000 service messages each month are free, per business phone number.** They do not roll over. The counter resets at 00:00 in your Messaging account's timezone, so `--timezone` matters: a message at 23:30 UTC on 31 October is already November in Cairo. From the 1,001st delivered service message, each one is charged at the service rate for its market.

**The free entry point window.** If a customer messages you from a click-to-WhatsApp ad, your reply within the 24-hour customer service window opens a window of up to 7 days. Marketing, utility, authentication and service messages to that person are free while it is open. The window starts at your first reply and does not extend when you send more. wa-bill detects this from the `referral` object on the inbound message, or from a `pricing.type` of `referral_conversion`.

**Utility templates inside the customer window.** Free from 1 July 2025, charged again from 1 October 2026. Utility outside the window was always charged.

**Service messages.** Free from 1 November 2024, charged again from 1 October 2026, above the free tier. Before 1 October 2026 the tool prices them at zero and says why, so a September log is not overcharged.

**Authentication-international.** Some markets have a higher authentication rate for businesses located elsewhere. Pass your own market and the tool prices it the way Meta does:

```
wa-bill examples/october-usage.csv --home-market EG
```

That moves authentication sent to Saudi numbers from 0.0107 to 0.0598, the authentication-international rate for Saudi Arabia. Your own market keeps the normal authentication rate.

**Not implemented: volume tiers.** Utility and authentication rates drop at volume, in steps that are market and category specific and aggregate across your whole business portfolio. wa-bill prices at list rates, which is the worst case. If your utility or authentication volume is large, check the volume-tier card before you treat the total as exact.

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

Inbound messages in the same payload are counted and never charged. The `referral` object on an inbound message is what opens an ad window.

**2. A per-message CSV log.** One row per message or status. Column names are matched loosely: `timestamp`/`time`/`sent_at`, `recipient`/`to`/`wa_id`, `category`/`pricing_category`, `status`, `message_id`/`wamid`, `pricing_type`, `billable`, `business_phone`, `template`, `direction`, `origin`.

```csv
timestamp,recipient,status,category,message_id,pricing_type,business_phone,template,direction
1790000000,201234567890,delivered,marketing,w1,regular,201000000001,promo_autumn,out
```

**3. A usage export.** One row per market, category and template, with counts. Useful when all you have is a month's roll-up.

```csv
month,category,market,count,template,business_phone,direction
2026-10,marketing,EG,18400,promo_black_friday,+201000000001,out
2026-10,,EG,52000,,+201000000001,in
```

A usage export has no per-message timestamps, so customer windows and ad windows cannot be inferred and the free tier is applied in row order. The report says so.

## Options

| Option | What it does |
| --- | --- |
| `--rates <file>` | Rate table to use. Default `data/rates.json`. |
| `--month <YYYY-MM>` | Count only that month. |
| `--business <phone>` | Count only that business phone number. |
| `--timezone <tz>` | Month boundaries and the free tier reset. Default `UTC`. Use your Messaging account timezone. |
| `--home-market <ISO>` | Your primary business market, for authentication-international pricing. |
| `--json` | Machine-readable output. |
| `--out <file>` | Write the report to a file. |
| `--no-advice` | Skip the "what to change" section. |
| `-h`, `--help` | Usage. |
| `-v`, `--version` | Version. |

No input file, or `-`, reads stdin: `cat webhooks.ndjson | wa-bill --json`.

To get the command on your path, run `npm link` once.

## The rate file

`data/rates.json` is plain JSON, and it is meant to be edited. Meta can change rates on the 1st of any quarter, so the numbers in this repository will go stale. **Check the current card before you trust a bill from it:** [Meta's pricing page](https://developers.facebook.com/docs/whatsapp/pricing), which links the USD, AED, SAR and other rate cards as CSV and PDF, plus the interactive rates at [business.whatsapp.com/products/platform-pricing](https://business.whatsapp.com/products/platform-pricing).

The file ships all 47 markets on Meta's card, in USD, effective 1 October 2026, including Egypt, Saudi Arabia and the UAE. Each market carries its country codes, its calling codes, and a rate per category:

```json
"Egypt": {
  "countries": ["EG"],
  "callingCodes": ["20"],
  "rates": { "marketing": 0.0644, "utility": 0.0036, "authentication": 0.0036, "service": 0.0036 },
  "authInternational": 0.065
}
```

The `rules` block holds the numbers that are not rates: the free tier size, the dates service and in-window utility started being charged, the ad window length and the customer window length. Change them the same way if Meta moves a date.

Two things worth knowing about the shipped numbers:

- They were checked on 30 December 2026 against Meta's own USD list-rates CSV and against an independent mirror of the same card. The two agree on every rate both publish.
- Meta's 1 January 2027 card changes India, Indonesia and Colombia only. Egypt, Saudi Arabia and the UAE are unchanged, so these rows stay right past the new year.

Rates are USD. If your Messaging account is billed in AED or SAR, copy the rates from that card into the same file; nothing else changes.

## Output for scripts

`--json` gives the whole model: `totals`, the `lines` ledger, `byCategory`, `byMarket`, `byTemplate`, `freeTier` per business number and month, `freeReasons` with what each free message would have cost, `findings` with a `savingMicros` where there is one, `projection`, `reconciliation`, and `warnings`.

Money is integer micro-dollars (`costMicros`) alongside a decimal (`cost`), so a rate times a count never drifts through float rounding. `$1,915.07` is `1915070000`.

```json
{
  "totals": { "delivered": 50000, "charged": 49000, "free": 1000, "costMicros": 1915070000 },
  "lines": [
    { "category": "marketing", "market": "Egypt", "reason": "charged",
      "rateMicros": 64400, "charged": 24400, "costMicros": 1571360000 }
  ],
  "findings": [
    { "id": "reclassify:order_dispatched", "severity": "high",
      "title": "Move \"order_dispatched\" from marketing to utility", "savingMicros": 255360000 }
  ]
}
```

## What it will not tell you

- **Volume tiers.** List rates only, as above.
- **Meta Business Agent messages.** Priced per token, not per message. They are counted and set aside rather than priced.
- **Whether a template really qualifies as utility.** The tool points at marketing templates whose names look transactional and prices the difference. Meta decides the category when you submit the template, so check the wording before you recategorise.
- **Which messages were free because of an ad.** If your log does not carry `referral` on inbound messages, no ad window can be detected, and the report says so instead of guessing.
- **Your invoice total to the cent.** Currency conversion, tax, and Meta's own rounding are outside this tool. It explains the per-message charges; your invoice adds what surrounds them.

## Tests

```
npm test
```

The main test is a hand-computed bill. `test/fixtures/october.ndjson` is a month of webhook payloads, and `test/fixtures/october.expected.json` holds the expected bill with the arithmetic written out line by line, including the 1,000 free service messages, the 6 messages inside an ad window, the one that arrived after the window closed, and the message that arrived three times as sent, delivered and read. If the rules engine and the rate file disagree with that file, the test fails.

The rest cover each rule on its own, the three input formats, the CLI, the rate file's integrity, and the report layout: no line wider than 78 columns, and the headline box padded to the column.

## License

MIT. Copyright Talkixa.
