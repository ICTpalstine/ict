import { NextRequest, NextResponse } from "next/server";
import { isMemberAuthConfigured } from "@/lib/member-auth";
import { confirmMemberEmail, isConfirmationToken } from "@/lib/member-confirmation";
import { accountMessages } from "@/lib/i18n/account";
import { isSameOriginMutation, readFormDataBody } from "@/lib/request-security";

export const runtime = "nodejs";

function accountRedirect(request: NextRequest, locale: "ar" | "en", confirmed: boolean) {
  const url = request.nextUrl.clone();
  url.pathname = `/${locale}/account`;
  url.search = confirmed ? "?confirmed=1" : "?auth_error=confirmation";
  return NextResponse.redirect(url, {
    status: 303,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export function GET(request: NextRequest) {
  const locale = request.nextUrl.searchParams.get("locale") === "en" ? "en" : "ar";
  const token = request.nextUrl.searchParams.get("token");
  if (!isConfirmationToken(token)) return accountRedirect(request, locale, false);

  const messages = accountMessages(locale);
  const html = `<!doctype html>
<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${messages.confirmButton}</title>
</head>
<body>
<main>
<h1>${messages.confirmButton}</h1>
<p>${messages.confirmPrompt}</p>
<form method="post" action="/api/auth/callback" enctype="multipart/form-data">
<input type="hidden" name="token" value="${token}">
<input type="hidden" name="locale" value="${locale}">
<button type="submit">${messages.confirmButton}</button>
</form>
</main>
</body>
</html>`;

  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "origin",
      "X-Robots-Tag": "noindex",
    },
  });
}

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request)) return new NextResponse(null, { status: 403 });
  const body = await readFormDataBody(request, 2048);
  if (!body.ok) return new NextResponse(null, { status: body.status });

  const locale = body.value.get("locale") === "en" ? "en" : "ar";
  const token = body.value.get("token");
  if (!isConfirmationToken(token)) return accountRedirect(request, locale, false);

  try {
    if (!isMemberAuthConfigured()) throw new Error("Member database unavailable");
    return accountRedirect(request, locale, await confirmMemberEmail(token));
  } catch {
    return new NextResponse(accountMessages(locale).confirmRetry, {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
}
