import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __envDir = dirname(fileURLToPath(import.meta.url));
// Works whether running from src/config/env.ts or dist/config/env.js or root cwd
dotenv.config({ path: resolve(__envDir, "../../.env"), quiet: true });
dotenv.config({ quiet: true });

import { z } from "zod";

const DEV_JWT_SECRET = "super_secret_jwt_key_ted_dev_2026_change_in_prod";

/** True for empty values and for the template values shipped in .env.example. */
export function isPlaceholder(value: string | undefined): boolean {
  const trimmed = (value ?? "").trim();
  return !trimmed || /placeholder|^your[_-]|_your_|change_?me/i.test(trimmed);
}

/** Optional credential: template values count as "not configured". */
const credential = z
  .string()
  .default("")
  .transform((value) => (isPlaceholder(value) ? "" : value.trim()));

const booleanFlag = (fallback: "true" | "false") =>
  z
    .enum(["true", "false"])
    .default(fallback)
    .transform((value) => value === "true");

const envSchema = z
  .object({
    NODE_ENV: z.string().default("development"),

    PORT: z.string().default("4000"),

    DATABASE_URL: z
      .string()
      .default("postgresql://rudra:qwerty@localhost:5432/ted"),

    REDIS_URL: z.string().default("redis://localhost:6379"),

    JWT_SECRET: z.string().min(1).default(DEV_JWT_SECRET),

    // Comma-separated extra origins allowed to make credentialed requests.
    CORS_ORIGINS: z.string().default(""),

    XAI_API_KEY: credential,

    XAI_API_BASE_URL: z.string().default("https://api.x.ai/v1"),

    GEMINI_API_KEY: credential,

    GOOGLE_CLIENT_ID: credential,

    GOOGLE_CLIENT_SECRET: credential,

    GOOGLE_REDIRECT_URI: z
      .string()
      .default("http://localhost:4000/api/auth/google/callback"),

    CLIENT_REDIRECT_URL: z.string().default("http://localhost:3000"),

    RAZORPAY_KEY_ID: credential,

    RAZORPAY_KEY_SECRET: credential,

    RAZORPAY_WEBHOOK_SECRET: credential,

    DEEPGRAM_API_KEY: credential,

    DEEPGRAM_API_BASE_URL: z.string().default("https://api.deepgram.com/v1"),

    AI_RESPONSE_DEBOUNCE_MS: z.string().default("120"),

    AI_FIRST_TOKEN_TIMEOUT_MS: z.coerce.number().int().positive().default(25000),

    DEEPGRAM_ENDPOINTING_MS: z.string().default("160"),

    AI_MAX_HISTORY_TURNS: z.coerce.number().int().positive().default(8),

    REALTIME_DISCONNECT_GRACE_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(15000),

    SESSION_QUOTA_ENABLED: booleanFlag("true"),
  })
  .superRefine((value, ctx) => {
    if (
      value.NODE_ENV === "production" &&
      (value.JWT_SECRET === DEV_JWT_SECRET || value.JWT_SECRET.length < 32)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_SECRET"],
        message:
          "JWT_SECRET must be a unique value of at least 32 characters in production.",
      });
    }
  });

export const env = envSchema.parse(process.env);

export const isProduction = env.NODE_ENV === "production";
