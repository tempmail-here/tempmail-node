export async function readFirst(client, inboxId) {
  const page = await client.listMessages(inboxId);
  if (!page.items.length) return;
  const message = await client.getMessage(inboxId, page.items[0].id);
  return client.downloadRaw(inboxId, message.id);
}
