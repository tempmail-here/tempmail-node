import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const apiCode = z.enum([
  "invalid_request",
  "invalid_cursor",
  "invalid_domain",
  "invalid_username",
  "invalid_key",
  "premium_required",
  "insufficient_scope",
  "not_found",
  "inbox_not_found",
  "message_not_found",
  "attachment_not_found",
  "download_unavailable",
  "method_not_allowed",
  "address_unavailable",
  "mailbox_limit",
  "rate_limited",
  "quota_exhausted",
  "premium_custom_limit",
  "service_unavailable",
  "domains_unavailable",
  "storage_unavailable",
]);
const id = z
  .string()
  .refine(
    (x) => /^[1-9][0-9]{0,19}$/.test(x) && BigInt(x) <= 18446744073709551615n,
  );
const n = z.number().int().nonnegative();
const receipt = z.object({ requestId: z.uuid() });
const inbox = z.object({
  id,
  address: z.string(),
  expiresAt: z.string(),
  short: z.boolean(),
});
const mail = z.object({
  id,
  sender: z.string().nullable(),
  subject: z.string().nullable(),
  receivedAt: z.string(),
  rawSize: n.nullable(),
});
const summary = mail.extend({
  hasAttachments: z.union([z.literal(0), z.literal(1)]).nullable(),
});
const detail = mail.extend({
  ...receipt.shape,
  text: z.string().nullable(),
  attachments: z.array(z.object({ id: n, filename: z.string() })),
});
const usage = receipt.extend({
  usage: z.object({
    included: n,
    cap: n.nullable(),
    limit: n,
    used: n,
    remaining: n,
    resetAt: z.string(),
    perMinute: n,
  }),
});
const page = <T extends z.ZodType>(item: T) =>
  receipt.extend({ items: z.array(item), next: id.nullable() });
export type Inbox = z.infer<typeof inbox>;
export type Message = z.infer<typeof detail>;
export type Summary = z.infer<typeof summary>;
export type Usage = z.infer<typeof usage>;
export interface Options {
  signal?: AbortSignal;
}
export interface ListOptions extends Options {
  before?: string;
}
export interface CreateOptions {
  username?: string;
  domain?: string;
}
export interface WaitOptions extends Options {
  afterId?: string;
  intervalMs?: number;
  timeoutMs?: number;
  maxAttempts?: number;
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 0,
    readonly retryAfter?: number,
    readonly requestId?: string,
  ) {
    super(code);
    this.name = "ApiError";
  }
}
function valid(value: string) {
  if (!id.safeParse(value).success) throw new TypeError("Invalid ID");
  return value;
}
function duration(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2147483647)
    throw new RangeError("Invalid duration");
  return ms;
}
function cursor(o: ListOptions) {
  return o.before === undefined ? "" : "?before=" + valid(o.before);
}
function messages(box: string) {
  return "/inboxes/" + valid(box) + "/messages";
}
function message(box: string, msg: string) {
  return messages(box) + "/" + valid(msg);
}

export class Client {
  #key: string;
  #timeout: number;
  constructor(key = process.env.TEMPMAIL_KEY, timeoutMs = 10000) {
    if (!key || !/^[A-Za-z0-9_-]+$/.test(key))
      throw new TypeError("Missing or invalid API key");
    this.#key = key;
    this.#timeout = duration(timeoutMs);
  }
  async #request<T>(
    path: string,
    schema: z.ZodType<T>,
    o: Options,
    method = "GET",
    body?: CreateOptions,
    binary?: string,
  ): Promise<T> {
    const timer = AbortSignal.timeout(this.#timeout);
    const signal = o.signal ? AbortSignal.any([timer, o.signal]) : timer;
    try {
      const r = await fetch("https://tempmail.here/api/v1" + path, {
        method,
        signal,
        redirect: "error",
        headers: {
          Authorization: "Bearer " + this.#key,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const rid = z.uuid().safeParse(r.headers.get("x-request-id")).data;
      if (!r.ok) {
        const retry = r.headers.get("retry-after");
        const error = z
          .object({ error: apiCode })
          .safeParse(await r.json().catch(() => null));
        throw new ApiError(
          error.data?.error ?? "http_error",
          r.status,
          retry && /^\d{1,10}$/.test(retry) ? Number(retry) : undefined,
          rid,
        );
      }
      const expected =
        method === "DELETE" ? 204 : method === "POST" ? 201 : 200;
      if (
        r.status !== expected ||
        (expected !== 204 &&
          r.headers.get("content-type")?.split(";")[0] !==
            (binary ?? "application/json"))
      ) {
        await r.body?.cancel();
        throw new ApiError("invalid_response", r.status, undefined, rid);
      }
      const value =
        expected === 204
          ? undefined
          : binary
            ? new Uint8Array(await r.arrayBuffer())
            : await r.json();
      const parsed = schema.safeParse(value);
      if (!parsed.success)
        throw new ApiError("invalid_response", r.status, undefined, rid);
      return parsed.data;
    } catch (e) {
      if (signal.aborted)
        throw new ApiError(o.signal?.aborted ? "cancelled" : "timeout");
      if (e instanceof ApiError) throw e;
      throw new ApiError(
        e instanceof SyntaxError ? "invalid_response" : "network_error",
      );
    }
  }
  usage(o: Options = {}) {
    return this.#request("/usage", usage, o);
  }
  domains(o: Options = {}) {
    return this.#request(
      "/domains",
      receipt.extend({ domains: z.array(z.string()) }),
      o,
    );
  }
  listInboxes(o: ListOptions = {}) {
    return this.#request("/inboxes" + cursor(o), page(inbox), o);
  }
  createInbox(body: CreateOptions = {}, o: Options = {}) {
    return this.#request(
      "/inboxes",
      inbox.extend(receipt.shape),
      o,
      "POST",
      body,
    );
  }
  getInbox(box: string, o: Options = {}) {
    return this.#request(
      "/inboxes/" + valid(box),
      inbox.extend(receipt.shape),
      o,
    );
  }
  deleteInbox(box: string, o: Options = {}) {
    return this.#request("/inboxes/" + valid(box), z.void(), o, "DELETE");
  }
  listMessages(box: string, o: ListOptions = {}) {
    return this.#request(messages(box) + cursor(o), page(summary), o);
  }
  getMessage(box: string, msg: string, o: Options = {}) {
    return this.#request(message(box, msg), detail, o);
  }
  deleteMessage(box: string, msg: string, o: Options = {}) {
    return this.#request(message(box, msg), z.void(), o, "DELETE");
  }
  downloadRaw(box: string, msg: string, o: Options = {}) {
    return this.#request(
      message(box, msg) + "/raw",
      z.instanceof(Uint8Array),
      o,
      "GET",
      undefined,
      "message/rfc822",
    );
  }
  downloadAttachment(box: string, msg: string, index: number, o: Options = {}) {
    if (!Number.isSafeInteger(index) || index < 0 || index > 9999999)
      throw new RangeError("Invalid attachment index");
    return this.#request(
      message(box, msg) + "/attachments/" + index,
      z.instanceof(Uint8Array),
      o,
      "GET",
      undefined,
      "application/octet-stream",
    );
  }
  async waitForMessage(
    box: string,
    {
      afterId,
      intervalMs = 10000,
      timeoutMs = 60000,
      maxAttempts = 6,
      signal,
    }: WaitOptions = {},
  ): Promise<Summary> {
    duration(intervalMs);
    duration(maxAttempts);
    const after = afterId === undefined ? 0n : BigInt(valid(afterId));
    const deadline = AbortSignal.timeout(duration(timeoutMs));
    const combined = signal ? AbortSignal.any([deadline, signal]) : deadline;
    try {
      for (let i = 0; i < maxAttempts; i++) {
        if (i) await sleep(intervalMs, undefined, { signal: combined });
        const hit = (
          await this.listMessages(box, { signal: combined })
        ).items.find((x) => BigInt(x.id) > after);
        if (hit) return hit;
      }
    } catch (e) {
      if (combined.aborted)
        throw new ApiError(signal?.aborted ? "cancelled" : "timeout");
      throw e;
    }
    throw new ApiError("timeout");
  }
}
