import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");

/**
 * Loads key=value pairs from a local .env file into process.env if not already set.
 */
export function loadDotEnv(envPath = path.join(ROOT_DIR, ".env")) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

export const LEAVE_POLICY = Object.freeze({
  maxAutoApproveDays: 3,
  maxSameDayReviewDays: 5,
  minAttendancePct: 75,
  maxSemesterLeaveDays: 10,
  maxRunDurationHours: 24
});

export function getConfig() {
  loadDotEnv();
  return {
    port: Number(process.env.PORT || 3000),
    geminiApiKey: (process.env.GEMINI_API_KEY || "").trim(),
    geminiModel: (process.env.GEMINI_MODEL || "gemini-2.5-flash").trim(),
    openaiApiKey: (process.env.OPENAI_API_KEY || "").trim(),
    openaiModel: (process.env.OPENAI_MODEL || "gpt-4o-mini").trim(),
    emailDeliveryMode: (process.env.EMAIL_DELIVERY_MODE || "auto").trim().toLowerCase(),
    resendApiKey: (process.env.RESEND_API_KEY || "").trim(),
    emailFrom: (process.env.EMAIL_FROM || "").trim(),
    smtpHost: (process.env.SMTP_HOST || "").trim(),
    smtpPort: Number(process.env.SMTP_PORT || 587),
    smtpSecure: String(process.env.SMTP_SECURE || "false").trim().toLowerCase() === "true",
    smtpUser: (process.env.SMTP_USER || "").trim(),
    smtpPass: process.env.SMTP_PASS || "",
    smtpFrom: (process.env.SMTP_FROM || "").trim()
  };
}
