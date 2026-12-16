import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Client } from "./dist/index.js";

const cases = JSON.parse(readFileSync("fixtures.json"));
const client = new Client("synthetic");
const json = Response.json.bind(Response);
test("contract", async (t) => {
  for (const [name, c] of Object.entries(cases)) {
    const mock = t.mock.method(globalThis, "fetch", (url, opts) => {
      assert.equal(url, "https://tempmail.here/api/v1" + c.path);
      assert.equal(opts.headers.Authorization, "Bearer synthetic");
      assert.equal(opts.method, c.method);
      assert.equal(opts.body, JSON.stringify(c.body));
      return new Response(
        c.type === "application/json" ? JSON.stringify(c.response) : c.response,
        { status: c.status, headers: { "content-type": c.type ?? "" } },
      );
    });
    const args = c.path
      .split("/")
      .filter((x) => /^\d+$/.test(x))
      .map((x) => (x === "0" ? 0 : x));
    const result = await client[name](...args);
    assert.deepEqual(
      result,
      typeof c.response === "string"
        ? new TextEncoder().encode(c.response)
        : (c.response ?? undefined),
    );
    mock.mock.restore();
  }
});
test("no automatic retries or secret disclosure", async (t) => {
  for (const [status, code] of [
    [401, "invalid_key"],
    [403, "insufficient_scope"],
    [404, "inbox_not_found"],
    [429, "quota_exhausted"],
    [429, "rate_limited"],
    [503, "service_unavailable"],
  ]) {
    const mock = t.mock.method(globalThis, "fetch", () =>
      json({ error: code }, { status, headers: { "retry-after": "42" } }),
    );
    for (const request of [
      client.createInbox(),
      client.deleteInbox("12"),
      client.waitForMessage("12"),
    ])
      await assert.rejects(request, {
        status,
        code,
        retryAfter: 42,
        message: code,
      });
    assert.equal(mock.mock.callCount(), 3);
    mock.mock.restore();
  }
});
test("pagination, bounded polling and cancellation", async (t) => {
  const page = cases.listMessages.response;
  const mock = t.mock.method(globalThis, "fetch", () =>
    json({ ...page, items: [], next: null }),
  );
  await client.listMessages("12", { before: "34" });
  assert.match(mock.mock.calls[0].arguments[0], /\?before=34$/);
  await assert.rejects(
    client.waitForMessage("12", { intervalMs: 1, maxAttempts: 2 }),
    { code: "timeout" },
  );
  assert.equal(mock.mock.callCount(), 3);
  const controller = new AbortController();
  const pending = client.waitForMessage("12", { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: "cancelled" });
  mock.mock.mockImplementation(() => json(page));
  assert.equal((await client.waitForMessage("12", { afterId: "33" })).id, "34");
  await assert.rejects(
    client.waitForMessage("12", { afterId: "34", timeoutMs: 10 }),
    { code: "timeout" },
  );
});
test("validation and timeout", async (t) => {
  for (const bad of ["0", "../", "18446744073709551616"])
    assert.throws(() => client.getInbox(bad));
  const mock = t.mock.method(globalThis, "fetch", () =>
    json({ text: "private" }),
  );
  await assert.rejects(client.usage(), { message: "invalid_response" });
  mock.mock.mockImplementation(
    (url, { signal }) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 500);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(signal.reason);
        });
      }),
  );
  await assert.rejects(new Client("synthetic", 10).usage(), {
    code: "timeout",
  });
});
test("loopback transport", async (t) => {
  const original = globalThis.fetch;
  const s = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(cases.usage.response));
  });
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  t.after(() => s.close());
  t.mock.method(globalThis, "fetch", (_, opts) =>
    original("http://127.0.0.1:" + s.address().port, opts),
  );
  assert.equal((await client.usage()).usage.remaining, 199);
});
test("examples", async (t) => {
  const { readFirst } = await import("./examples/inbox.mjs");
  const queue = ["usage", "listMessages", "getMessage", "downloadRaw"];
  t.mock.method(globalThis, "fetch", () => {
    const c = cases[queue.shift()];
    return c.type === "application/json"
      ? json(c.response)
      : new Response(c.response, { headers: { "content-type": c.type } });
  });
  process.env.TEMPMAIL_KEY = "synthetic";
  await import("./examples/usage.mjs");
  assert.equal(
    new TextDecoder().decode(await readFirst(client, "12")),
    cases.downloadRaw.response,
  );
});
test("malformed IDs and unexpected server errors are redacted", async (t) => {
  assert.throws(() => client.getInbox("private_body"), {
    name: "TypeError",
    message: "Invalid ID",
  });
  t.mock.method(globalThis, "fetch", () =>
    json({ error: "private_body" }, { status: 500 }),
  );
  await assert.rejects(client.usage(), {
    code: "http_error",
    message: "http_error",
  });
});
