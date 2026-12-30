# Publishing checklist

Nothing here is done automatically. This is the list for the day the repository goes public.

## Repository description (the About box)

> Explain a WhatsApp Cloud API bill line by line: per-message rates, the free service tier, ad windows, and what to change next month.

## Topics

```
whatsapp
whatsapp-cloud-api
whatsapp-business-api
whatsapp-pricing
meta
pricing
billing
cost-analysis
per-message-pricing
conversation-pricing
marketing-messages
utility-templates
service-messages
cli
nodejs
mena
egypt
saudi-arabia
uae
talkixa
```

## Swap in the clone one-liner

The README opens with the line that works from a downloaded folder:

```
cd wa-bill && node bin/wa-bill.js examples/october-usage.csv
```

Once the repository has a URL, replace it with:

```
git clone https://github.com/<org>/wa-bill && cd wa-bill && node bin/wa-bill.js examples/october-usage.csv
```

## Add the repository field to package.json

```json
"repository": { "type": "git", "url": "git+https://github.com/<org>/wa-bill.git" },
"homepage": "https://github.com/<org>/wa-bill#readme",
"bugs": { "url": "https://github.com/<org>/wa-bill/issues" }
```

## npm

Not published, by design. If that changes: `npm publish --access public`, after checking the name is still free with `npm view wa-bill`.

## Regenerating the demo GIF

`docs/demo.gif` is a real recording of the command in the README, paced so it can be read. To rebuild it:

```
pip install --user asciinema
asciinema rec /tmp/demo.cast --overwrite --cols 80 --rows 59 \
  --command "bash docs/record-demo.sh"
agg /tmp/demo.cast docs/demo.gif --font-size 13 --theme asciinema --speed 1.2 --last-frame-duration 3
```

`agg` is a single binary from https://github.com/asciinema/agg/releases.

## Before you tag a release

- Re-read [Meta's pricing page](https://developers.facebook.com/docs/whatsapp/pricing) and confirm `data/rates.json` still matches. The file records the date it was checked.
- `npm test` green.
- The output block in the README still matches a real run. Regenerate it rather than editing it by hand.
