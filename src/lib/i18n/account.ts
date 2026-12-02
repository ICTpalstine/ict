import ar from "@/messages/ar.json";
import en from "@/messages/en.json";

export function accountMessages(locale: unknown) {
  return locale === "en" ? en.account : ar.account;
}
