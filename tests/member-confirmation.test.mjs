import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { SMTPServer } from "smtp-server";

const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? "");
assert.equal(dbUrl.hostname, "127.0.0.1", "Use an isolated, loopback PostgreSQL database");
assert.equal(dbUrl.pathname, "/ict_confirmation_test", "Use the dedicated disposable test database");

const siteUrl = "https://ict-confirmation.example.test";

async function availablePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function decodeMessage(message) {
  const [headers, ...body] = message.split(/\r?\n\r?\n/);
  const content = body.join("\n\n");
  if (/content-transfer-encoding: base64/i.test(headers)) {
    return Buffer.from(content, "base64").toString("utf8");
  }
  return content.replace(/=\r?\n/g, "").replace(/=3D/gi, "=");
}

test("a failed resend preserves the old link and a successful resend replaces it", { timeout: 45_000 }, async (t) => {
  const db = new pg.Client({ connectionString: dbUrl.href });
  await db.connect();
  t.after(() => db.end());

  const messages = new Map();
  const rejected = new Set();
  const smtp = new SMTPServer({
    secure: true,
    disabledCommands: ["AUTH"],
    onRcptTo(address, _session, callback) {
      if (rejected.delete(address.address)) {
        return callback(Object.assign(new Error("Test SMTP rejected the recipient"), { responseCode: 451 }));
      }
      callback();
    },
    onData(stream, session, callback) {
      let message = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => { message += chunk; });
      stream.on("error", callback);
      stream.on("end", () => {
        const { address } = session.envelope.rcptTo[0];
        messages.set(address, [...(messages.get(address) ?? []), decodeMessage(message)]);
        callback();
      });
    },
  });
  await new Promise((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  t.after(() => smtp.close());

  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const app = spawn(process.execPath, [
    "--import", join(import.meta.dirname, "fixtures/local-confirmation-smtp.mjs"),
    "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port),
  ], {
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.href,
      NEXT_PUBLIC_SITE_URL: siteUrl,
      GMAIL_USER: "sender@example.test",
      GMAIL_APP_PASSWORD: "local-smtp-fixture",
      TEST_CONFIRMATION_SMTP_PORT: String(smtp.server.address().port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  for (const stream of [app.stdout, app.stderr]) {
    stream.on("data", (chunk) => { serverLog += chunk.toString(); });
  }
  const appExited = once(app, "exit");
  t.after(async () => {
    if (app.exitCode === null) app.kill();
    await appExited;
  });

  async function request(path, options = {}) {
    return fetch(new URL(path, origin), {
      ...options,
      headers: { Origin: origin, ...options.headers },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  }

  let ready = false;
  for (let attempt = 0; attempt < 40 && app.exitCode === null; attempt++) {
    const response = await request("/api/admin/session").catch(() => null);
    if (response?.ok) {
      ready = true;
      break;
    }
    await delay(250);
  }
  assert.ok(ready, `Application did not start: ${serverLog}`);

  const auth = (payload, cookie) => request("/api/member/auth?locale=en", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ ...payload, locale: "en" }),
  });

  async function signup() {
    const email = `confirm-${randomUUID()}@example.test`;
    const response = await auth({ action: "signup", email, password: randomUUID() });
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith("ict_member_session="))?.split(";")[0];
    assert.ok(cookie);
    assert.equal((await response.json()).member.emailConfirmed, false);
    assert.equal(messages.get(email)?.length, 1);
    return { email, cookie };
  }

  async function allowResend(email) {
    const result = await db.query(
      `UPDATE members SET confirmation_expires_at = confirmation_expires_at - INTERVAL '2 minutes'
       WHERE email = $1 RETURNING confirmation_token, confirmation_expires_at`,
      [email],
    );
    return result.rows[0];
  }

  function tokenFromEmail(email, index) {
    const [link] = messages.get(email)[index].match(/https:\/\/[^\s]+\/api\/auth\/callback\?token=[a-f0-9]{64}&locale=en/) ?? [];
    assert.ok(link, "Confirmation URL was missing from the email");
    return new URL(link).searchParams.get("token");
  }

  async function confirm(token, outcome) {
    const form = new FormData();
    form.set("token", token);
    form.set("locale", "en");
    const response = await request("/api/auth/callback", { method: "POST", body: form });
    assert.equal(response.status, 303);
    assert.equal(new URL(response.headers.get("location")).search, outcome);
  }

  const failed = await signup();
  const firstToken = tokenFromEmail(failed.email, 0);
  const previous = await allowResend(failed.email);

  rejected.add(failed.email);
  assert.equal((await auth({ action: "resend" }, failed.cookie)).status, 503);
  assert.equal(messages.get(failed.email).length, 1);
  const afterFailure = await db.query(
    "SELECT confirmation_token, confirmation_expires_at FROM members WHERE email = $1",
    [failed.email],
  );
  assert.deepEqual(afterFailure.rows[0], previous);
  await confirm(firstToken, "?confirmed=1");
  await confirm(firstToken, "?auth_error=confirmation");

  const successful = await signup();
  const replacedToken = tokenFromEmail(successful.email, 0);
  assert.equal((await auth({ action: "resend" }, successful.cookie)).status, 429);
  await allowResend(successful.email);
  const resends = await Promise.all([
    auth({ action: "resend" }, successful.cookie),
    auth({ action: "resend" }, successful.cookie),
  ]);
  assert.deepEqual(resends.map(({ status }) => status).sort(), [200, 429]);
  assert.equal(messages.get(successful.email).length, 2);
  const newToken = tokenFromEmail(successful.email, 1);
  assert.notEqual(replacedToken, newToken);
  await confirm(replacedToken, "?auth_error=confirmation");
  await confirm(newToken, "?confirmed=1");
});
