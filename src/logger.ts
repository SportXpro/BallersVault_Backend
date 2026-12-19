import { pino, type Logger } from "pino";

/** Paths redacted from every log line: credentials, tokens and private contact details. */
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "*.token",
  "*.transaction",
  "*.code",
  "*.email",
  "*.legalName",
  "*.dateOfBirth",
  "*.guardian",
  "*.guardianContact",
];

export function createLogger(nodeEnv: string): Logger {
  return pino({
    level: nodeEnv === "test" ? "silent" : (process.env.LOG_LEVEL ?? "info"),
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    ...(nodeEnv === "development"
      ? { transport: { target: "pino-pretty", options: { singleLine: true } } }
      : {}),
  });
}

export type { Logger };
