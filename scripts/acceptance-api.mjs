import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

const baseUrl = (process.env.ACCEPTANCE_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const password = process.env.ADMIN_PASSWORD;
const sessionSecret = process.env.ADMIN_SESSION_SECRET;
const databaseUrl = process.env.DATABASE_URL;
assert.ok(password, "Set ADMIN_PASSWORD for the test server.");
assert.ok(sessionSecret && sessionSecret.length >= 32, "Set ADMIN_SESSION_SECRET (32+ chars) for the test server.");
assert.ok(databaseUrl, "Set DATABASE_URL and run this only against a disposable test database.");
assert.match(new URL(databaseUrl).pathname, /_(test|testing)$/, "Refusing to run unless the database name ends in _test or _testing.");
const { Pool } = await import("pg");
const db = new Pool({ connectionString: databaseUrl, ssl: databaseUrl.includes("localhost") || databaseUrl.includes("127.0.0.1") ? false : { rejectUnauthorized: false } });

const origin = new URL(baseUrl).origin;
let cookie;
let passed = 0;

async function check(name, callback) {
  await callback();
  passed += 1;
  console.log(`PASS ${name}`);
}

async function json(path, method = "GET", body, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(method === "GET" ? {} : { origin }),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, data: await response.json().catch(() => null) };
}

async function upload(files) {
  const form = new FormData();
  for (const file of files) form.append("files", file.blob, file.name);
  const response = await fetch(`${baseUrl}/api/admin/media`, {
    method: "POST",
    headers: { origin, cookie },
    body: form,
  });
  return { response, data: await response.json().catch(() => null) };
}

function content(id, status = "draft", title = `Acceptance ${id}`, type = "resource") {
  return {
    id, slug: id, type, title, titleEn: title,
    summary: "Temporary API acceptance test record.", summaryEn: "Temporary API acceptance test record.",
    category: "General", categoryEn: "General", url: "https://example.com/acceptance",
    tags: ["acceptance"], status,
  };
}

const { response: unauthenticated } = await json("/api/admin/content");
assert.equal(unauthenticated.status, 401, "Admin API must reject requests without a session.");
passed += 1;
console.log("PASS unauthenticated admin access rejected");

const expiredAt = String(Date.now() - 60_000);
const nonce = Buffer.from(randomUUID()).toString("base64url");
const payload = `${expiredAt}.${nonce}`;
const signature = createHmac("sha256", sessionSecret).update(payload).digest("base64url");
const expired = await fetch(`${baseUrl}/api/admin/content`, {
  headers: { cookie: `ict_admin_session=${payload}.${signature}` },
});
assert.equal(expired.status, 401, "Expired admin session must be rejected.");
passed += 1;
console.log("PASS expired admin session rejected");

const login = await fetch(`${baseUrl}/api/admin/session`, {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ password }),
});
assert.equal(login.status, 200, "Admin login should succeed using the test password.");
cookie = login.headers.getSetCookie().find((value) => value.startsWith("ict_admin_session="))?.split(";", 1)[0];
assert.ok(cookie, "Admin login should set its session cookie.");
console.log("PASS admin login creates a session");

const ids = [`accept-${randomUUID().replaceAll("-", "")}`, `accept-${randomUUID().replaceAll("-", "")}`];
const categoryNames = Object.fromEntries(["course", "ai-tool", "resource", "opportunity", "event"].map((type) => [type, `Acceptance ${type} ${randomUUID().slice(0, 8)}`]));
const typeIds = Object.keys(categoryNames).map((type) => `accept-${type.replaceAll("-", "")}-${randomUUID().replaceAll("-", "")}`);
const linkId = `accept-${randomUUID().replaceAll("-", "")}`;
let originalLinks = [];
let communityLinksCaptured = false;
let mediaIds = [];
let persistentMediaId = null;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p1cAAAAASUVORK5CYII=", "base64");
const asFile = (name, bytes = png, type = "image/png") => ({ name, blob: new Blob([bytes], { type }) });

try {
  const beforeLinks = await json("/api/admin/community-links");
  assert.equal(beforeLinks.response.status, 200);
  originalLinks = beforeLinks.data.items;
  communityLinksCaptured = true;

  await check("draft creation and duplicate ID update", async () => {
    const first = await json("/api/admin/content", "POST", content(ids[0]));
    assert.equal(first.response.status, 200);
    const second = await json("/api/admin/content", "POST", content(ids[0], "draft", `Updated ${ids[0]}`));
    assert.equal(second.response.status, 200);
    const list = await json("/api/admin/content");
    assert.equal(list.data.items.filter((item) => item.id === ids[0]).length, 1);
    assert.equal(list.data.items.find((item) => item.id === ids[0]).title, `Updated ${ids[0]}`);
    const search = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent(`Updated ${ids[0]}`)}&locale=en`).then((r) => r.json());
    assert.equal(search.count, 0, "Draft must remain private from public search.");
  });

  await check("invalid content input rejected", async () => {
    const invalid = await json("/api/admin/content", "POST", { ...content(ids[0]), url: "javascript:alert(1)" });
    assert.equal(invalid.response.status, 400);
  });

  await check("create, update, publish, search, and delete all five content types", async () => {
    const types = ["course", "ai-tool", "resource", "opportunity", "event"];
    for (const [index, type] of types.entries()) {
      const id = typeIds[index];
      const created = await json("/api/admin/content", "POST", content(id, "draft", `Draft ${type}`, type));
      assert.equal(created.response.status, 200);
      const publishedTitle = `Published ${type} ${id}`;
      const updated = await json("/api/admin/content", "POST", content(id, "published", publishedTitle, type));
      assert.equal(updated.response.status, 200);
      const search = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent(publishedTitle)}&locale=en`).then((r) => r.json());
      assert.ok(search.items.some((item) => item.slug === id), `${type} should appear in public search after publishing.`);
      const deletion = await fetch(`${baseUrl}/api/admin/content?id=${id}`, { method: "DELETE", headers: { origin, cookie } });
      assert.equal(deletion.status, 200);
      const removed = await json("/api/admin/content");
      assert.ok(!removed.data.items.some((item) => item.id === id));
    }
  });

  await check("content save failure returns a server error without persisting", async () => {
    const failedId = `accept-reject-${randomUUID().replaceAll("-", "")}`;
    const constraint = `acceptance_content_reject_${randomUUID().replaceAll("-", "")}`;
    await db.query(`ALTER TABLE site_content_records ADD CONSTRAINT ${constraint} CHECK (id <> '${failedId}') NOT VALID`);
    try {
      const failed = await json("/api/admin/content", "POST", content(failedId));
      assert.equal(failed.response.status, 500);
      const persisted = await db.query("SELECT 1 FROM site_content_records WHERE id = $1", [failedId]);
      assert.equal(persisted.rowCount, 0);
    } finally {
      await db.query(`ALTER TABLE site_content_records DROP CONSTRAINT IF EXISTS ${constraint}`);
    }
  });

  await check("independent concurrent content writes preserved", async () => {
    const writes = await Promise.all(ids.map((id) => json("/api/admin/content", "POST", content(id, "published"))));
    assert.ok(writes.every(({ response }) => response.status === 200));
    const list = await json("/api/admin/content");
    assert.ok(ids.every((id) => list.data.items.some((item) => item.id === id)));
    const search = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent(`Acceptance ${ids[1]}`)}&locale=en`).then((r) => r.json());
    assert.ok(search.items.some((item) => item.slug === ids[1]), "Published item should appear in public search.");
  });

  await check("category additions persist across all five content types", async () => {
    for (const [type, name] of Object.entries(categoryNames)) {
      const add = await json("/api/admin/categories", "POST", { type, name });
      assert.equal(add.response.status, 200);
    }
    const list = await json("/api/admin/categories");
    for (const [type, name] of Object.entries(categoryNames)) assert.ok(list.data.categories[type].includes(name));
  });

  await check("community links validate IDs and persist", async () => {
    const duplicate = await json("/api/admin/community-links", "PUT", { items: [
      { id: linkId, platform: "other", title: "One", url: "https://example.com/1" },
      { id: linkId, platform: "other", title: "Two", url: "https://example.com/2" },
    ] });
    assert.equal(duplicate.response.status, 400);
    const save = await json("/api/admin/community-links", "PUT", { items: [
      { id: linkId, platform: "other", title: "Acceptance link", titleEn: "Acceptance link", url: "https://example.com/acceptance" },
    ] });
    assert.equal(save.response.status, 200);
    const list = await json("/api/admin/community-links");
    assert.ok(list.data.items.some((item) => item.id === linkId));
  });

  await check("image upload, serving, size/type validation", async () => {
    const accepted = await upload([asFile("acceptance.png")]);
    assert.equal(accepted.response.status, 201);
    mediaIds = accepted.data.items.map((item) => item.id);
    const served = await fetch(`${baseUrl}/api/media/${mediaIds[0]}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);

    const unsupported = await upload([asFile("invalid.txt", Buffer.from("not an image"), "text/plain")]);
    assert.equal(unsupported.response.status, 415);
    const oversized = await upload([asFile("too-large.png", Buffer.alloc(3 * 1024 * 1024 + 1))]);
    assert.equal(oversized.response.status, 413);
  });

  await check("partial image batch rolls back after a database error", async () => {
    const constraint = `acceptance_reject_${randomUUID().replaceAll("-", "")}`;
    const before = Number((await db.query("SELECT count(*) FROM media_assets")).rows[0].count);
    await db.query(`ALTER TABLE media_assets ADD CONSTRAINT ${constraint} CHECK (name <> 'reject.png') NOT VALID`);
    try {
      const failedBatch = await upload([asFile("accepted-first.png"), asFile("reject.png")]);
      assert.equal(failedBatch.response.status, 500, "A forced insert failure should return a server error.");
      const after = Number((await db.query("SELECT count(*) FROM media_assets")).rows[0].count);
      assert.equal(after, before, "The earlier file in a failed batch must not remain stored.");
    } finally {
      await db.query(`ALTER TABLE media_assets DROP CONSTRAINT IF EXISTS ${constraint}`);
    }
  });

  await check("image replacement and deletion", async () => {
    const replacement = await upload([asFile("replacement.png")]);
    assert.equal(replacement.response.status, 201);
    const replacementId = replacement.data.items[0].id;
    mediaIds.push(replacementId);
    const updated = await json("/api/admin/content", "POST", { ...content(ids[1], "published"), imageUrl: `/api/media/${replacementId}` });
    assert.equal(updated.response.status, 200);
    const removeOld = await fetch(`${baseUrl}/api/admin/media?id=${mediaIds[0]}`, { method: "DELETE", headers: { origin, cookie } });
    assert.equal(removeOld.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/media/${mediaIds[0]}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/media/${replacementId}`)).status, 200);
  });

  await check("repeated deletion of seeded content returns 404", async () => {
    const list = await json("/api/admin/content");
    const existing = await db.query("SELECT id FROM site_content_records");
    const storedIds = new Set(existing.rows.map(({ id }) => id));
    const seedId = list.data.items.find((item) => !storedIds.has(item.id))?.id;
    assert.ok(seedId, "A disposable test database must include seeded content.");
    const path = `/api/admin/content?id=${encodeURIComponent(seedId)}`;
    try {
      assert.equal((await json(path, "DELETE")).response.status, 200);
      assert.equal((await json(path, "DELETE")).response.status, 404);
    } finally {
      await db.query("DELETE FROM site_content_records WHERE id = $1 AND is_deleted", [seedId]);
    }
  });

  await check("content and media deletions persist", async () => {
    for (const id of ids) {
      const deletion = await fetch(`${baseUrl}/api/admin/content?id=${id}`, { method: "DELETE", headers: { origin, cookie } });
      assert.equal(deletion.status, 200);
    }
    const mediaDeletion = await fetch(`${baseUrl}/api/admin/media?id=${mediaIds.at(-1)}`, { method: "DELETE", headers: { origin, cookie } });
    assert.equal(mediaDeletion.status, 200);
    const list = await json("/api/admin/content");
    assert.ok(ids.every((id) => !list.data.items.some((item) => item.id === id)));
  });

  await check("upload image for the post-restart persistence check", async () => {
    const mediaFile = process.env.ACCEPTANCE_MEDIA_ID_FILE;
    assert.ok(mediaFile, "Set ACCEPTANCE_MEDIA_ID_FILE for the restart persistence check.");
    const uploaded = await upload([asFile("restart-persistence.png")]);
    assert.equal(uploaded.response.status, 201);
    persistentMediaId = uploaded.data.items[0].id;
    const stored = await db.query("SELECT data FROM media_assets WHERE id = $1", [persistentMediaId]);
    assert.equal(stored.rowCount, 1, "Uploaded image must be stored in PostgreSQL.");
    assert.deepEqual(stored.rows[0].data, png);
    await writeFile(mediaFile, persistentMediaId, "utf8");
  });
} finally {
  for (const id of ids) {
    await fetch(`${baseUrl}/api/admin/content?id=${id}`, { method: "DELETE", headers: { origin, cookie } }).catch(() => {});
  }
  for (const id of typeIds) {
    await fetch(`${baseUrl}/api/admin/content?id=${id}`, { method: "DELETE", headers: { origin, cookie } }).catch(() => {});
  }
  for (const id of mediaIds) {
    if (id !== persistentMediaId) {
      await fetch(`${baseUrl}/api/admin/media?id=${id}`, { method: "DELETE", headers: { origin, cookie } }).catch(() => {});
    }
  }
  if (communityLinksCaptured) {
    await json("/api/admin/community-links", "PUT", { items: originalLinks }).catch(() => {});
  }
  for (const [type, name] of Object.entries(categoryNames)) {
    await db.query("DELETE FROM site_categories WHERE type = $1 AND name = $2", [type, name]).catch(() => {});
  }
  await fetch(`${baseUrl}/api/admin/session`, { method: "DELETE", headers: { origin, cookie } }).catch(() => {});
  await db.end();
}

console.log(`Acceptance API checks passed: ${passed}`);
