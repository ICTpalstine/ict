import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getMemberUser,
  isMemberAuthConfigured,
  MemberAuthError,
  memberNotConfigured,
  signInMember,
  signOutMember,
  signUpMember,
} from "@/lib/member-auth";
import { sendMemberConfirmation } from "@/lib/member-confirmation";
import { accountMessages } from "@/lib/i18n/account";
import {
  badRequestResponse,
  consumeRateLimit,
  isSameOriginMutation,
  readJsonBody,
} from "@/lib/request-security";

export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store" };
const localeSchema = z.enum(["ar", "en"]).default("ar");
const authSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["signup", "login"]),
    email: z.string().trim().email().max(254),
    password: z.string().min(8).max(128),
    locale: localeSchema,
  }),
  z.object({ action: z.literal("resend"), locale: localeSchema }),
]);

export async function GET(request: NextRequest) {
  if (!isMemberAuthConfigured()) return memberNotConfigured(request.nextUrl.searchParams.get("locale"));
  const user = await getMemberUser();
  return NextResponse.json({ authenticated: Boolean(user), member: user }, { headers });
}

export async function POST(request: NextRequest) {
  const messages = accountMessages(request.nextUrl.searchParams.get("locale"));
  if (!isSameOriginMutation(request)) return badRequestResponse(403, messages.invalidRequest);
  const limit = consumeRateLimit(request, "member-auth", 12, 15 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json({ error: messages.rateLimited }, {
      status: 429,
      headers: { ...headers, "Retry-After": String(limit.retryAfterSeconds) },
    });
  }

  const body = await readJsonBody(request, 8 * 1024);
  if (!body.ok) return badRequestResponse(body.status, messages.invalidRequest);
  const parsed = authSchema.safeParse(body.value);
  if (!parsed.success) return badRequestResponse(400, messages.invalidFields);

  const { action, locale } = parsed.data;
  const localized = accountMessages(locale);
  if (!isMemberAuthConfigured()) return memberNotConfigured(locale);

  try {
    if (action === "resend") {
      const user = await getMemberUser();
      if (!user) return badRequestResponse(401, localized.signinRequired);
      const status = await sendMemberConfirmation(user, locale);
      if (status === "cooldown") {
        return NextResponse.json({ error: localized.cooldown }, {
          status: 429,
          headers: { ...headers, "Retry-After": "60" },
        });
      }
      if (status === "sendFailed") return badRequestResponse(503, localized.sendFailed);
      return NextResponse.json({ message: localized[status], emailConfirmed: status === "alreadyConfirmed" }, { headers });
    }

    if (action === "signup") {
      const { member } = await signUpMember(parsed.data);
      const confirmation = await sendMemberConfirmation(member, locale);
      return NextResponse.json(
        { authenticated: true, member, confirmationMessage: localized[confirmation] },
        { headers },
      );
    }

    const { member } = await signInMember(parsed.data);
    return NextResponse.json({ authenticated: true, member }, { headers });
  } catch (error) {
    if (error instanceof MemberAuthError) {
      return badRequestResponse(error.code === "duplicateEmail" ? 409 : 401, localized[error.code]);
    }
    return badRequestResponse(503, localized.authUnavailable);
  }
}

export async function DELETE(request: NextRequest) {
  const locale = request.nextUrl.searchParams.get("locale");
  const messages = accountMessages(locale);
  if (!isMemberAuthConfigured()) return memberNotConfigured(locale);
  if (!isSameOriginMutation(request)) return badRequestResponse(403, messages.invalidRequest);
  try {
    await signOutMember();
    return NextResponse.json({ authenticated: false }, { headers });
  } catch {
    return badRequestResponse(503, messages.authUnavailable);
  }
}
