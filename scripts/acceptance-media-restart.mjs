import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const databaseUrl = process.env.DATABASE_URL;
const mediaFile = process.env.ACCEPTANCE_MEDIA_ID_FILE;
const baseUrl = (process.env.ACCEPTANCE_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
assert.ok(databaseUrl, "Set DATABASE_URL and run this only against a disposable test database.");
assert.match(new URL(databaseUrl).pathname, /_(test|testing)$/, "Refusing to run unless the database name ends in _test or _testing.");
assert.ok(mediaFile, "Set ACCEPTANCE_MEDIA_ID_FILE from the preceding API acceptance step.");

const id = (await readFile(mediaFile, "utf8")).trim();
assert.match(id, /^[0-9a-f-]{36}$/i, "The saved media ID is invalid.");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p1cAAAAASUVORK5CYII=", "base64");
const { Pool } = await import("pg");
const db = new Pool({ connectionString: databaseUrl, ssl: databaseUrl.includes("localhost") || databaseUrl.includes("127.0.0.1") ? false : { rejectUnauthorized: false } });

try {
  let response;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    response = await fetch(`${baseUrl}/api/media/${id}`).catch(() => null);
    if (response?.status === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  assert.equal(response?.status, 200, "The image should still be served after restarting the app.");
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  const stored = await db.query("SELECT 1 FROM media_assets WHERE id = $1", [id]);
  assert.equal(stored.rowCount, 1);
  console.log("PASS uploaded image remains available after app restart");
} finally {
  await db.query("DELETE FROM media_assets WHERE id = $1", [id]).catch(() => {});
  await db.end();
}
