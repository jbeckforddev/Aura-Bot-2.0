# Native newsletter status transport

Protocol reference: [RaidenX Baileys, newsletter-status.js](https://github.com/kazehayadev01/raidenx-baileys/blob/main/lib/Utils/newsletter-status.js), which credits LevviSync; [whatsmeow StatusAttribution](https://pkg.go.dev/go.mau.fi/whatsmeow/proto/waStatusAttributions) confirms enum 9. Implemented independently against the observed wire format; no dependency replacement.

Native status uses the `status` tag, CDN media handle (`media_id`) for media, and a matching status-class ACK. Image and video are the standard client-supported types; text/audio/GIF are dependent on server feature support. Stickers and non-media documents are rejected rather than posted as ordinary updates. The channel must have status publishing enabled. No regular-post fallback. Live WhatsApp rendering has not yet been verified.
