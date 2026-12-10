# Webhooks

A webhook tells another tool that a meeting's summary is ready. Swaraloka sends nothing until you add an address in **Settings > Integrations**. You can have up to 10.

## What is sent

One `POST` request with a JSON body each time a summary finishes:

```json
{
  "event": "summary.completed",
  "id": "5f0c6c0e-2f0b-4a53-9d0e-3c1f0a9b7e21",
  "sent_at": "2026-12-10T09:30:00.123456+00:00",
  "meeting": {
    "id": "meeting-0b6f2c1e-7a34-4d0e-9a51-2f6c8d3e4b10",
    "title": "Weekly product sync",
    "created_at": "2026-12-10T09:00:00.654321+00:00"
  }
}
```

- By default only the meeting's id, title and date are sent.
- If you turn on **Include the summary** for a webhook, the body also has `summary_markdown` with the summary text as it was generated, which can start with a `# Title` line. The transcript and the recording are never sent.
- **Send test** in a webhook's menu sends `{"event": "ping", ...}` with no meeting content.

## Where it can go

- The address must start with `https://`.
- `http://` is accepted only for this computer (`localhost`, `127.x.x.x`, `::1`), for tools running locally. Such a request never goes through a proxy.
- Redirects are not followed, so a delivery only goes to the address you entered.
- Addresses with a user name or password in them are refused.

## Checking a delivery

Each webhook has its own secret, shown when you add it and available again under **Copy secret**. Every request carries these headers:

| Header | Value |
| --- | --- |
| `X-Swaraloka-Event` | `summary.completed` or `ping` |
| `X-Swaraloka-Delivery` | The delivery's id (same as `id` in the body). Retries reuse it |
| `X-Swaraloka-Signature` | `t=<unix seconds>,v1=<hex>` |

`v1` is HMAC-SHA256 over `<t>.<raw request body>`, with the secret (the whole `whsec_...` text) as the key. To check a delivery, compute the same value from the raw body and compare; refuse requests whose `t` is more than a few minutes old.

```python
import hashlib, hmac, time

def is_from_swaraloka(secret: str, signature_header: str, raw_body: bytes) -> bool:
    try:
        parts = dict(p.split("=", 1) for p in signature_header.split(","))
        sent_at, given = int(parts["t"]), parts["v1"]
    except (KeyError, ValueError):
        return False
    signed = str(sent_at).encode() + b"." + raw_body
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    fresh = abs(time.time() - sent_at) < 300
    return fresh and hmac.compare_digest(expected, given)
```

## Delivery

- A request waits up to 10 seconds for an answer. Any `2xx` answer counts as delivered.
- If there is no answer, or the answer is `408`, `429` or `5xx`, the delivery is tried again after 5 seconds and then after 30 seconds. Other answers are not retried.
- A delivery that still fails is dropped; it is not queued for later. Settings shows the result of the latest delivery when you open it.
- A retry is skipped if you deleted, switched off or changed the webhook in the meantime.
- A failed delivery never affects the summary itself.

The secret is stored in the app's database on this computer, so Settings can show it to you again when you set up the receiving end.
