import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const baseUrl = new URL(process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:3100");
const bypass = process.env.SMOKE_VERCEL_BYPASS_TOKEN;
const writesEnabled = process.env.SMOKE_WRITE === "1";

if (!["http:", "https:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
  throw new Error("SMOKE_BASE_URL must be an HTTP(S) URL without credentials.");
}

async function request(path, status, options = {}) {
  const { cookie, body, method = "GET" } = options;
  const headers = new Headers();
  if (bypass) headers.set("x-vercel-protection-bypass", bypass);
  if (cookie) headers.set("Cookie", cookie);
  if (method !== "GET") headers.set("Origin", baseUrl.origin);
  if (body) headers.set("Content-Type", "application/json");

  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers,
    body: body && JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const acceptable = Array.isArray(status) ? status : [status];
  assert.ok(acceptable.includes(response.status), `${method} ${path}: expected HTTP ${acceptable.join(" or ")}, got ${response.status}`);
  return response;
}

function sessionCookie(response) {
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("ict_member_session="));
  assert.ok(cookie, "Missing member session cookie");
  for (const attribute of ["httponly", "secure", "samesite=lax"]) {
    assert.ok(cookie.toLowerCase().includes(attribute), `Missing session cookie flag: ${attribute}`);
  }
  return cookie.split(";")[0];
}

async function checkMember() {
  const account = {
    email: `preview-smoke+${randomUUID()}@example.test`,
    password: randomUUID(),
    locale: "ar",
  };
  const auth = (action, overrides = {}, status = 200) =>
    request("/api/member/auth", status, { method: "POST", body: { ...account, ...overrides, action } });

  const signup = await auth("signup");
  const signupCookie = sessionCookie(signup);
  assert.ok((await signup.json()).authenticated, "Signup did not authenticate the member");

  const events = await request("/api/member/events", 200, { cookie: signupCookie });
  assert.equal((await events.json()).eventsEnabled, false, "New members should start with alerts off");
  await request("/api/member/auth", 200, { method: "DELETE", cookie: signupCookie });
  const signedOut = await request("/api/member/session", 200, { cookie: signupCookie });
  assert.equal((await signedOut.json()).authenticated, false, "Logout did not invalidate the session");

  // The older release used 400 and the confirmation update uses 401.
  const wrongPassword = await auth("login", { password: randomUUID() }, [400, 401]);
  assert.equal((await wrongPassword.json()).authenticated ?? false, false);

  const loginCookie = sessionCookie(await auth("login"));
  const session = await request("/api/member/session", 200, { cookie: loginCookie });
  assert.equal((await session.json()).member?.email, account.email, "Login did not restore the member");
  await request("/api/member/auth", 200, { method: "DELETE", cookie: loginCookie });
}

async function main() {
  const health = await request("/api/health", 200);
  assert.equal((await health.json()).status, "ok");
  assert.match(health.headers.get("cache-control") ?? "", /no-store/);

  for (const locale of ["ar", "en"]) {
    const page = await request(`/${locale}/account`, 200);
    assert.match(await page.text(), new RegExp(`<html[^>]*lang="${locale}"`));
    const missing = await request(`/${locale}/courses/${randomUUID()}`, 404);
    const heading = locale === "en" ? "We couldn" : "ما لقينا الصفحة.";
    assert.ok((await missing.text()).includes(heading), `Missing localized 404 heading for ${locale}`);
  }

  const member = await request("/api/member/session", 200);
  assert.equal((await member.json()).authenticated, false);
  await request("/api/member/events", 401);
  await request("/api/admin/content", 401);

  if (writesEnabled) await checkMember();
  console.log(`Preview smoke checks passed (${writesEnabled ? "with member signup, login and logout" : "read-only"}).`);
}

main().catch((error) => {
  console.error(`Preview smoke failed: ${error instanceof Error ? error.message : "request failed"}`);
  process.exitCode = 1;
});
