import { NextRequest, NextResponse } from "next/server";
import {
  clearLegacyMemberCookies,
  getMemberUser,
  isMemberAuthConfigured,
  memberNotConfigured,
} from "@/lib/member-auth";

export async function GET(request: NextRequest) {
  if (!isMemberAuthConfigured()) return memberNotConfigured(request.nextUrl.searchParams.get("locale"));
  const user = await getMemberUser();
  const response = NextResponse.json(
    {
      authenticated: Boolean(user),
      member: user,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
  clearLegacyMemberCookies(response);
  return response;
}
