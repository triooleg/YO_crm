import assert from "node:assert/strict";
import test from "node:test";
import { chatwootConversationId, chatwootConversationInboxUrl, chatwootEchoDecision, chatwootMultipartBody, remoteMediaUrl } from "../src/communications/chatwoot-delivery.ts";

const event = {
  channel: "CHATWOOT",
  direction: "OUTBOUND",
  externalSenderId: "contact-1",
  externalMessageId: "chatwoot:2:1838",
  content: "[Фото]",
  receivedAt: new Date("2026-08-31T10:00:00.000Z"),
  accountId: "2",
  inboxId: "2",
  metadata: { messageType: "image", chatwootConversationId: "115", attachments: [{ type: "image", url: "https://chatwoot.yoleotard.com/rails/active_storage/photo", mimeType: "image/jpeg" }] },
};

test("Chatwoot echo preserves CRM metadata, stores provider snapshot and is retry-idempotent", () => {
  const localAttachment = { type: "image", url: "/api/communications/files/local.jpg", path: "local.jpg" };
  const existing = { source: "CRM", provider: "CHATWOOT", attachments: [localAttachment], chatwootConversationId: "115" };
  const first = chatwootEchoDecision(existing, event.metadata, "hash-1", { seenAt: event.receivedAt.toISOString(), accountId: "2", inboxId: "2" });
  assert.equal(first.kind, "SYNC");
  assert.equal(first.metadata.source, "CRM");
  assert.deepEqual(first.metadata.attachments, [localAttachment]);
  assert.deepEqual(first.metadata.chatwootWebhook, event.metadata);
  assert.equal(first.metadata.chatwootWebhookPayloadHash, "hash-1");
  assert.deepEqual(chatwootEchoDecision(first.metadata, event.metadata, "hash-1", { seenAt: event.receivedAt.toISOString() }), { kind: "UNCHANGED" });
});

test("Chatwoot media accepts only the exact configured origin through every redirect", () => {
  const origin = "https://chatwoot.yoleotard.com";
  assert.equal(remoteMediaUrl(`${origin}/rails/active_storage/photo`, origin)?.origin, origin);
  assert.equal(remoteMediaUrl("https://chatwoot.yoleotard.com:8443/private", origin), undefined);
  assert.equal(remoteMediaUrl("https://127.0.0.1/private", origin), undefined);
  const firstRedirect = remoteMediaUrl(`${origin}/redirect`, origin);
  assert.ok(firstRedirect);
  assert.equal(remoteMediaUrl(new URL("https://internal.example/file", firstRedirect).toString(), origin), undefined);
});

test("Chatwoot conversation link is scoped to the configured HTTPS account", () => {
  assert.equal(chatwootConversationInboxUrl("https://chatwoot.yoleotard.com", "2", "115"), "https://chatwoot.yoleotard.com/app/accounts/2/conversations/115");
  assert.equal(chatwootConversationInboxUrl("https://user:pass@chatwoot.yoleotard.com", "2", "115"), "");
  assert.equal(chatwootConversationInboxUrl("javascript:alert(1)", "2", "115"), "");
  assert.equal(chatwootConversationInboxUrl("https://chatwoot.yoleotard.com", "2/x", "115"), "");
});

test("Chatwoot conversation link survives a newer local message without provider metadata", () => {
  const messages = [
    { metadata: { source: "CRM" } },
    { metadata: { source: "CHATWOOT", chatwootConversationId: "115" } },
  ];
  assert.equal(chatwootConversationId(messages), "115");
});

test("Chatwoot multipart includes text and one attachment in the same provider request", async () => {
  const form = chatwootMultipartBody("Текст вместе с фото", { bytes: new Uint8Array([1, 2, 3]), name: "photo.jpg", mimeType: "image/jpeg" });
  assert.equal(form.get("message_type"), "outgoing");
  assert.equal(form.get("private"), "false");
  assert.equal(form.get("content"), "Текст вместе с фото");
  const file = form.get("attachments[]");
  assert.ok(file instanceof Blob);
  assert.equal(file.type, "image/jpeg");
  assert.equal(file.size, 3);
  assert.equal(file.name, "photo.jpg");
});

test("Chatwoot multipart preserves an MP4 video attachment", async () => {
  const form = chatwootMultipartBody("Короткое видео", { bytes: new Uint8Array([0, 0, 0, 24]), name: "clip.mp4", mimeType: "video/mp4" });
  const file = form.get("attachments[]");
  assert.ok(file instanceof Blob);
  assert.equal(file.type, "video/mp4");
  assert.equal(file.name, "clip.mp4");
});

test("Chatwoot sends all selected photos in one multipart message", () => {
  const photos = ["front.png", "back.png"].map(name => ({ bytes: new Uint8Array([1, 2, 3]), name, mimeType: "image/png" }));
  const form = chatwootMultipartBody("Two views", photos);
  assert.equal(form.get("content"), "Two views");
  assert.deepEqual(form.getAll("attachments[]").map(file => file.name), ["front.png", "back.png"]);
});

test("Chatwoot multipart snapshots only the selected view of each buffer", async () => {
  const pooled = Buffer.from([8, 1, 2, 9]).subarray(1, 3);
  const shared = new Uint8Array(new SharedArrayBuffer(4));
  shared.set([8, 3, 4, 9]);
  const form = chatwootMultipartBody("", [
    { bytes: pooled, name: "pooled.jpg", mimeType: "image/jpeg" },
    { bytes: shared.subarray(1, 3), name: "shared.jpg", mimeType: "image/jpeg" },
  ]);
  pooled.fill(0);
  shared.fill(0);
  const files = form.getAll("attachments[]");
  const contents = await Promise.all(files.map(async (file) => [...new Uint8Array(await file.arrayBuffer())]));
  assert.deepEqual(contents, [[1, 2], [3, 4]]);
});
