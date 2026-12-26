import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { z } from "zod";

process.env.RAZORPAY_KEY_ID = "rzp_test_unit123";
process.env.RAZORPAY_KEY_SECRET = "unit_key_secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "unit_webhook_secret";

const { parseAiJson } = await import("../src/utils/ai-json.js");
const { streamWithTimeout } = await import("../src/modules/ai/stream.js");
const { verifyPaymentSignature, verifyWebhookSignature } = await import(
  "../src/modules/billing/helpers/verify.signature.js"
);
const { isAllowedOrigin } = await import("../src/config/cors.js");
const { isPlaceholder } = await import("../src/config/env.js");
const { encodeStereoPcm16, StreamResampler } = await import(
  "../../web/app/lib/realtime/pcm.js"
);

const { buildGoalContext, selectRelevantText, splitIntoChunks } = await import(
  "../src/modules/goals/context.js"
);

const schema = z.object({ headline: z.string() });
const expected = { headline: "Two Sum" };

test("parseAiJson accepts bare, fenced and wrapped JSON", () => {
  const json = JSON.stringify(expected);
  for (const text of [
    json,
    "```json\n" + json + "\n```",
    "```\n" + json + "\n```",
    "```JSON\r\n" + json + "\r\n```  \n",
    "Here you go:\n```json\n" + json + "\n```\nHope that helps {really}!",
  ]) {
    assert.deepEqual(parseAiJson(text, schema), expected, text);
  }
  assert.deepEqual(
    parseAiJson('{"headline":"a } and ``` and \\" inside"}', schema),
    { headline: 'a } and ``` and " inside' },
  );
});

test("parseAiJson returns null for unusable responses", () => {
  for (const text of [
    undefined,
    "",
    "Sorry, I cannot do that.",
    '```json\n{"headline":"cut o',
    "{headline: nope}",
    '{"other":"shape"}',
  ]) {
    assert.equal(parseAiJson(text, schema), null, String(text));
  }
});

test("payment and webhook signatures", () => {
  const sign = (secret: string, content: string) =>
    crypto.createHmac("sha256", secret).update(content).digest("hex");
  const payment = sign("unit_key_secret", "order_1|pay_1");

  assert.equal(verifyPaymentSignature("order_1", "pay_1", payment), true);
  assert.equal(verifyPaymentSignature("order_1", "pay_2", payment), false);
  assert.equal(verifyPaymentSignature("order_1", "pay_1", "short"), false);
  assert.equal(verifyPaymentSignature("order_1", "pay_1", ""), false);

  const body = '{"event": "payment.captured" }';
  const webhook = sign("unit_webhook_secret", body);
  assert.equal(verifyWebhookSignature(body, webhook), true);
  assert.equal(verifyWebhookSignature(body + " ", webhook), false);
});

test("origins and placeholders", () => {
  for (const origin of [
    undefined,
    "http://localhost:3000",
    "http://127.0.0.1:3001",
    "file://",
    "app://ted",
  ]) {
    assert.equal(isAllowedOrigin(origin), true, String(origin));
  }
  for (const origin of [
    "null",
    "https://evil.example",
    "http://localhost.evil.example",
    "http://localhost:3000.evil.example",
  ]) {
    assert.equal(isAllowedOrigin(origin), false, origin);
  }
  assert.equal(isPlaceholder("your_gemini_api_key_here"), true);
  assert.equal(isPlaceholder("rzp_test_your_key_id"), true);
  assert.equal(isPlaceholder("rzp_test_A1b2C3d4"), false);
});

const never = () => new Promise<void>(() => {});

test("streamWithTimeout aborts a silent stream and drops late tokens", async () => {
  let upstream: AbortSignal | undefined;
  let emitLate = (_token: string) => {};
  const tokens: string[] = [];

  await assert.rejects(
    streamWithTimeout(
      (emit, signal) => {
        upstream = signal;
        emitLate = emit;
        return never(); // Ignores the signal, like a badly behaved SDK
      },
      (token) => tokens.push(token),
      30,
      new AbortController().signal,
    ),
    /timed out/,
  );
  emitLate("late");
  assert.equal(upstream?.aborted, true);
  assert.deepEqual(tokens, []);
});

test("streamWithTimeout keeps slow but steady streams alive", async () => {
  const tokens: string[] = [];
  await streamWithTimeout(
    async (emit) => {
      for (const token of ["a", "b", "c", "d"]) {
        await new Promise((r) => setTimeout(r, 60));
        emit(token);
      }
    },
    (token) => tokens.push(token),
    150, // Shorter than the whole stream
    new AbortController().signal,
  );
  assert.equal(tokens.join(""), "abcd");
});

test("streamWithTimeout stops when the session ends", async () => {
  const session = new AbortController();
  const stream = streamWithTimeout(never, () => {}, 5000, session.signal);
  session.abort(new Error("Session ended"));
  await assert.rejects(stream, /Session ended/);
});

test("PCM encoding is interleaved little-endian Int16", () => {
  const bytes = new Uint8Array(
    encodeStereoPcm16(
      new Float32Array([1, -1, 2]),
      new Float32Array([0, 0.5, -2]),
    ),
  );
  assert.deepEqual(
    [...bytes],
    [0xff, 0x7f, 0, 0, 0, 0x80, 0, 0x40, 0xff, 0x7f, 0, 0x80],
  );
});

for (const inputRate of [48000, 44100, 16000, 8000]) {
  test(`resampling ${inputRate} Hz to 16 kHz keeps duration and pitch`, () => {
    const resampler = new StreamResampler(inputRate);
    const output: number[] = [];
    const blocks = Math.floor((inputRate * 2) / 4096);
    for (let block = 0; block < blocks; block += 1) {
      const input = Float32Array.from({ length: 4096 }, (_, i) =>
        Math.sin((2 * Math.PI * 440 * (block * 4096 + i)) / inputRate),
      );
      output.push(...resampler.process(input));
    }

    const seconds = (blocks * 4096) / inputRate;
    assert.ok(Math.abs(output.length - seconds * 16000) <= 3, `${output.length}`);

    let crossings = 0;
    for (let i = 1; i < output.length; i += 1) {
      if (output[i - 1] < 0 && output[i] >= 0) crossings += 1;
    }
    assert.ok(Math.abs(crossings / seconds - 440) < 2, `${crossings / seconds}`);
    // No jumps at block boundaries
    for (let i = 1; i < output.length; i += 1) {
      assert.ok(Math.abs(output[i] - output[i - 1]) < 0.2, `jump at ${i}`);
    }
  });
}

test("goal context picks the matching parts within budget", () => {
  const filler = Array.from(
    { length: 40 },
    (_, i) => `Entry ${i}: maintained internal reporting dashboards for the finance department and wrote weekly notes.`,
  );
  const kafka = "Scaled the Kafka pipeline at Acme from 2k to 90k events per second.";
  filler.splice(25, 0, kafka);
  const text = ["Jane Doe, senior backend engineer.", ...filler].join("\n\n");

  const picked = selectRelevantText(text, "How did you scale Kafka?", 600);
  assert.ok(picked.length <= 600, String(picked.length));
  assert.ok(picked.includes(kafka));
  assert.ok(picked.startsWith("Jane Doe"), "the opening always comes along");
  assert.equal(selectRelevantText("short", "anything", 600), "short");
  assert.match(selectRelevantText(text, "Tell me about yourself", 600), /^Jane Doe/);

  // A text without any break is still cut into usable chunks without loss.
  const solid = "x".repeat(1800);
  assert.equal(splitIntoChunks(solid).join(""), solid);
  assert.ok(splitIntoChunks(solid).every((chunk) => chunk.length <= 500));

  const goal = { title: "Acme", resume: text, jobDescription: "", stories: "" };
  const followUp = buildGoalContext(goal, "Can you go deeper?", "Tell me about Kafka");
  assert.ok(followUp.includes(kafka), "follow-ups use the previous question");
  assert.ok(!followUp.includes("JOB DESCRIPTION:"), "empty sections are left out");
  assert.equal(buildGoalContext({ ...goal, resume: " " }, "Hi"), "");
});
