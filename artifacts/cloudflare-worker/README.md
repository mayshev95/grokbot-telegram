# Cloudflare Worker snapshot

Bundled live Worker `grokbot-telegram`, downloaded from Cloudflare and checked into Git as a deploy artifact.

| Field | Value |
| --- | --- |
| Script | `grokbot-telegram` |
| Live version | see `metadata.json` |
| Entrypoint | `worker.js` |
| Source | TypeScript under `src/adapters/cloudflare/` |

`worker.js` is the Workers runtime bundle (not the TypeScript sources). `metadata.json` records version id, compatibility date, Durable Object binding, and **secret names only** — never secret values.

Re-download (requires `CLOUDFLARE_API_TOKEN` or Wrangler login):

```bash
ACCOUNT_ID=2151a7eb96380d41592181f0ed64efd3
curl -sS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/grokbot-telegram/content/v2" \
  -o /tmp/grokbot-worker.multipart
```

Then extract the `worker.js` part from the multipart response.
