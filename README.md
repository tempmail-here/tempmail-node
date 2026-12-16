# TempMail.here for Node.js

Use the official [TempMail.here](https://tempmail.here/) client to receive temporary email, check application notifications and retrieve original messages in authorized tests.

## Install from source

Node.js 22+ with native fetch. ESM with bundled TypeScript declarations (TypeScript 5.9+, NodeNext). Use dynamic import() from CommonJS. Pass an AbortSignal in the options object to cancel. The runtime owns the connection pool.

Clone this repository and run the following in its root. No registry release is required.

```sh
git clone https://github.com/tempmail-here/tempmail-node.git
cd tempmail-node
npm ci
npm pack
# From your application directory, install the resulting archive
npm install /path/to/tempmail-here-sdk-0.1.0.tgz
```

## Quick start

Create a read key under [API keys](https://tempmail.here/account/api-keys/) with active Premium. Put it in TEMPMAIL_KEY using your server's secret manager or pass it as the first Client argument. Use a write key only for creation and deletion.

```js
import { Client, ApiError } from "@tempmail-here/sdk";

const client = new Client();
try {
  console.log((await client.usage()).usage.remaining);
} catch (error) {
  if (error instanceof ApiError) {
    console.error(error.status, error.code, error.retryAfter);
  }
  throw error;
}
```

## Read an original email

Pass an active inbox ID from the inbox list as a string. This example spends one call for an empty inbox or three for a successful download.

```js
export async function readFirst(client, inboxId) {
  const page = await client.listMessages(inboxId);
  if (!page.items.length) return;
  const message = await client.getMessage(inboxId, page.items[0].id);
  return client.downloadRaw(inboxId, message.id);
}
```

See the [method table](https://github.com/tempmail-here/tempmail-api#coverage) for domains, inbox creation and deletion, messages and zero-based attachment downloads. Pass next as before on the same list until null. Each page holds up to 25 items. Treat filenames, EML and attachment bytes as untrusted. Never log messages, codes, keys or authorization headers.

## Waiting and limits

Use `await client.waitForMessage("12", { afterId: "34" })` with your inbox and last seen ID. Each check scans the newest page for a larger numeric ID. Omit the threshold to accept existing mail. This helper can miss older messages in bursts. Use pagination for full scans.

Defaults are a 10-second request timeout and six checks at most, starting immediately and spaced 10 seconds apart within 60 seconds. Durations are milliseconds. Cancellation reports cancelled. Each successful check, empty or populated, costs one call. All keys share 10 requests per UTC minute. Usage checks count against this rate only. Other successes cost one monthly call each. Monthly Premium includes 200 and annual Premium 300 per UTC month, subject to your account cap.

ApiError exposes status, code and optional retry delay in seconds. Status zero indicates a client-side failure. For 401 check the key, for 403 check scope and subscription. A missing or expired inbox may return 404. Stop on 429 and respect Retry-After or the quota reset. There are no implicit retries. Retry transient read failures with bounded backoff only if budget permits. Reconcile uncertain writes by listing resources first.

## Development

Run `npm ci && npm test` for synthetic contract, example and loopback tests. See the [Developer Center](https://tempmail.here/docs/), [release guide](https://github.com/tempmail-here/tempmail-api/blob/main/MAINTENANCE.md) and [contribution guide](https://github.com/tempmail-here/.github/blob/main/CONTRIBUTING.md). For private support contact support@tempmail.here with a request ID.

## License

[MIT](LICENSE)
