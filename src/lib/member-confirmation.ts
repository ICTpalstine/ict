import "server-only";

import { createHash, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { query, withTransaction } from "@/lib/db";
import { ensureSchema } from "@/lib/db-init";
import { gmailConfig } from "@/lib/event-mailer";
import { accountMessages } from "@/lib/i18n/account";
import type { MemberUser } from "@/lib/member-auth";
import { getSiteUrl } from "@/lib/urls";

const tokenPattern = /^[a-f0-9]{64}$/;
const tokenLifetimeHours = 24;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function isConfirmationToken(token: unknown): token is string {
  return typeof token === "string" && tokenPattern.test(token);
}

export async function sendMemberConfirmation(member: MemberUser, locale: "ar" | "en") {
  if (member.emailConfirmed) return "alreadyConfirmed";
  const config = gmailConfig();
  if (!config) return "sendFailed";

  try {
    const link = new URL("/api/auth/callback", getSiteUrl());
    const token = randomBytes(32).toString("hex");
    link.searchParams.set("token", token);
    link.searchParams.set("locale", locale);

    // A failed SMTP attempt rolls back the replacement, preserving the previous link.
    return await withTransaction(async (client) => {
      const updated = await client.query(
        `UPDATE members
         SET confirmation_token = $2,
             confirmation_expires_at = NOW() + $3 * INTERVAL '1 hour',
             updated_at = NOW()
         WHERE id = $1 AND email_confirmed_at IS NULL
           AND (confirmation_expires_at IS NULL
             OR confirmation_expires_at <= NOW() + $3 * INTERVAL '1 hour' - INTERVAL '1 minute')`,
        [member.id, hashToken(token), tokenLifetimeHours],
      );
      if (updated.rowCount !== 1) return "cooldown";

      const transport = nodemailer.createTransport({
        service: "gmail",
        auth: config,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      const messages = accountMessages(locale);
      await transport.sendMail({
        from: { name: "ICT Community", address: config.user },
        to: member.email,
        subject: messages.confirmEmailSubject,
        text: [messages.confirmEmailIntro, link.href, messages.confirmEmailExpiry].join("\n\n"),
      });
      return "sent";
    });
  } catch {
    return "sendFailed";
  }
}

export async function confirmMemberEmail(token: string) {
  await ensureSchema();
  const result = await query(
    `UPDATE members
     SET email_confirmed_at = NOW(), confirmation_token = NULL,
         confirmation_expires_at = NULL, updated_at = NOW()
     WHERE confirmation_token = $1 AND email_confirmed_at IS NULL
       AND confirmation_expires_at > NOW()`,
    [hashToken(token)],
  );
  return result.rowCount === 1;
}
