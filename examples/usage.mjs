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
