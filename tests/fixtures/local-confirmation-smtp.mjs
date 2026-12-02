// Loaded only by the integration test's child process.
import dns from "node:dns";
import tls from "node:tls";

const resolve4 = dns.Resolver.prototype.resolve4;
const connect = tls.connect;
const smtpPort = Number(process.env.TEST_CONFIRMATION_SMTP_PORT);

if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
  throw new Error("A local confirmation SMTP port is required");
}

dns.Resolver.prototype.resolve4 = function (host, ...args) {
  if (host === "smtp.gmail.com") {
    process.nextTick(args.at(-1), null, ["127.0.0.1"]);
    return;
  }
  return resolve4.call(this, host, ...args);
};

tls.connect = function (options, ...args) {
  if (options?.servername === "smtp.gmail.com" || options?.host === "smtp.gmail.com") {
    return connect.call(this, {
      ...options,
      host: "127.0.0.1",
      port: smtpPort,
      rejectUnauthorized: false,
    }, ...args);
  }
  return connect.call(this, options, ...args);
};
