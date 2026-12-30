# Publishing checklist

Nothing here is done automatically. This is the list for the day the repository goes public.

## Repository description (the About box)

> Audit a WhatsApp Business Platform bill: Meta per-message rates and volume tiers, your BSP fees, and the difference between the invoice you were sent and what your own webhook log explains.

## Topics

```
whatsapp
whatsapp-business-api
whatsapp-cloud-api
whatsapp-pricing
invoice
invoice-reconciliation
bill-audit
billing
cost-analysis
volume-tiers
per-message-pricing
twilio
360dialog
bsp
cli
nodejs
egypt
saudi-arabia
uae
mena
```

Applied on the repository on 30 December 2026, twenty topics, the maximum GitHub allows.

## Published

Live at https://github.com/Saferico/wa-bill, public, MIT, topics applied.

The README opens with the clone one-liner, `package.json` carries `repository`, `homepage` and `bugs`, and the demo image is served from raw.githubusercontent.com so it renders on the repository page.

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
