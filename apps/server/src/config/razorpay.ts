import Razorpay from "razorpay";
import { env } from "./env.js";
import { ServiceUnavailableError } from "../utils/error.js";

const RAZORPAY_KEY_PATTERN = /^rzp_(test|live)_[A-Za-z0-9]+$/;

export function isRazorpayConfigured(): boolean {
  return (
    RAZORPAY_KEY_PATTERN.test(env.RAZORPAY_KEY_ID) &&
    Boolean(env.RAZORPAY_KEY_SECRET)
  );
}

export function isRazorpayTestMode(): boolean {
  return env.RAZORPAY_KEY_ID.startsWith("rzp_test_");
}

export function assertRazorpayConfigured(): void {
  if (!isRazorpayConfigured()) {
    throw new ServiceUnavailableError(
      "Payments are not configured. Set RAZORPAY_KEY_ID (rzp_test_... or rzp_live_...) and RAZORPAY_KEY_SECRET in apps/server/.env, then restart the server.",
    );
  }
}

let client: Razorpay | null = null;

// Created on first use because the SDK throws when the key is missing.
export function getRazorpay(): Razorpay {
  assertRazorpayConfigured();
  client ??= new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });
  return client;
}
