# Native newsletter status transport

Protocol reference: [RaidenX Baileys, newsletter-status.js](https://github.com/kazehayadev01/raidenx-baileys/blob/main/lib/Utils/newsletter-status.js), which credits LevviSync; [whatsmeow StatusAttribution](https://pkg.go.dev/go.mau.fi/whatsmeow/proto/waStatusAttributions) confirms enum 9. Implemented independently against the observed wire format; no dependency replacement.

Native status uses the `status` tag, CDN media handle (`media_id`) for media, and a matching status-class ACK. Image and video are the standard client-supported types; text/audio/GIF are dependent on server feature support. Stickers and non-media documents are rejected rather than posted as ordinary updates. The channel must have status publishing enabled. No regular-post fallback. Live WhatsApp rendering has not yet been verified.

## Server-side verification

The web MEX `FetchNewsletterAdminCapabilities` query (`9801384413216421`, variable `newsletter_id`, result `xwa2_newsletter_admin.capabilities`) is cross-checked with [wappmeow](https://github.com/eduhdev021/wappmeow/blob/main/spec/mex/index.js). No dependency is installed. Missing or unknown `CHANNEL_STATUS_PRODUCER` prevents sending. An ACK is followed by the correlated status echo (up to eight seconds if needed) and a read-only `statuses` query. A successful result requires an exact match with the stanza ID or the correlated server ID. No normal-post fallback or automatic retry of the send. `gstatus --check [id]` in a channel performs a read-only diagnostic; `gstatus --channel <link> --check [id]` requires the same socket identity. Client-side rendering still needs live verification.
