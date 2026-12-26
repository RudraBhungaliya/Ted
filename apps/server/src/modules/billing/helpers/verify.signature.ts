import crypto from "node:crypto";
import { env } from "../../../config/env.js";
import { assertRazorpayConfigured } from "../../../config/razorpay.js";
import { ServiceUnavailableError } from "../../../utils/error.js";

function matchesHmac(
  content: string | Buffer,
  secret: string,
  signature: string,
): boolean {
  const expected = crypto.createHmac("sha256", secret).update(content).digest();
  const received = Buffer.from(signature, "hex");

  // timingSafeEqual throws when the lengths differ.
  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(received, expected)
  );
}

// Both functions refuse to run without a real secret: verifying against a
// template value would let anyone who has read the repo forge a payment.

export function verifyWebhookSignature(
  rawBody: string | Buffer,
  signature: string,
) {
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    throw new ServiceUnavailableError(
      "Razorpay webhooks are not configured. Set RAZORPAY_WEBHOOK_SECRET in apps/server/.env to the secret from the Razorpay dashboard.",
    );
  }
  return matchesHmac(rawBody, env.RAZORPAY_WEBHOOK_SECRET, signature);
}

export function verifyPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
) {
  assertRazorpayConfigured();
  return matchesHmac(
    `${orderId}|${paymentId}`,
    env.RAZORPAY_KEY_SECRET,
    signature,
  );
}
