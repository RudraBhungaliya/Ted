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
const { measureLevels } = await import("../../web/app/lib/realtime/pcm.js");
const { encodeStereoPcm16, StreamResampler } = await import(
  "../../web/public/capture-worklet.js"
);

const { buildGoalContext, selectRelevantText, splitIntoChunks } = await import(
  "../src/modules/goals/context.js"
);

const { buildKnowledgeContext, buildKnowledgeIndex, findPassages, splitIntoPassages } =
  await import("../src/modules/goals/knowledge.js");

const { classifyQuestion } = await import("../src/modules/ai/question-type.js");
const { buildSystemPrompt } = await import("../src/modules/ai/prompts.js");

const { countFillers, removeHesitations, trackAnswer, trackInterviewerSpeech, clearCoaching, getSpeakingTotals } =
  await import("../src/modules/realtime/coaching.js");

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

test("questions are classified by type", () => {
  const cases = {
    behavioral: [
      "Tell me about a time you had a conflict with a coworker.",
      "Okay great, so can you give me an example of when you missed a deadline?",
      "Tell me about a time you scaled a service to millions of users.",
      "Have you ever disagreed with your manager?",
      "What's your proudest achievement?",
      "How do you handle negative feedback?",
      "Describe a challenging project you worked on.",
      "Can you talk about a project that didn't go as planned?",
      "What's the hardest bug you've ever fixed?",
      "How did you handle a situation when a release went wrong?",
    ],
    coding: [
      "Write a function that reverses a linked list.",
      "Given an array of integers, return the two numbers that add up to a target.",
      "What's the time complexity of quicksort?",
      "How would you find duplicates in an array?",
      "Implement an LRU cache.",
      "Let's say you have a sorted array, how do you find a number in it?",
      "Could you solve the two sum problem?",
      "Design an algorithm to detect a cycle in a graph.",
    ],
    system_design: [
      "Design a URL shortener.",
      "Let's design Instagram.",
      "How would you build something like WhatsApp?",
      "How do you make sure the service stays up if a data center fails?",
      "How would you design Twitter's news feed?",
      "Can you design a rate limiter for our API?",
      "How would you scale a chat app to ten million users?",
      "When would you use sharding over replication?",
    ],
    general: [
      "Tell me about yourself.",
      "Why do you want to work here?",
      "What are your strengths and weaknesses?",
      "What is the difference between a process and a thread?",
      "What do you know about design patterns?",
      "What does the word design mean to you?",
      "How do you build a relationship with your team?",
      "Is there anything you'd like to ask us?",
      "Do you have any questions for us?",
    ],
  };
  for (const [type, questions] of Object.entries(cases)) {
    for (const question of questions) {
      const previous = ["What is your notice period?"];
      assert.deepEqual(
        classifyQuestion(question, previous),
        { type, isFollowUp: false },
        question,
      );
    }
  }
});

test("follow-ups keep the topic until a new question comes", () => {
  const asked = ["Design a URL shortener."];
  const expectNext = (question: string, type: string, isFollowUp: boolean) => {
    assert.deepEqual(classifyQuestion(question, asked), { type, isFollowUp }, question);
    asked.push(question);
  };
  expectNext("Okay, why is that?", "system_design", true);
  expectNext("Can you go a bit deeper?", "system_design", true);
  expectNext("And what if the database goes down?", "system_design", true);
  expectNext("What's the time complexity of that?", "coding", true);
  expectNext("Tell me about a time you failed.", "behavioral", false);
  expectNext("What was the outcome?", "behavioral", true);
  expectNext("What would you do differently?", "behavioral", true);
  expectNext("Why do you want this job?", "general", false);

  // Nothing to follow up on at the start of a session.
  assert.equal(classifyQuestion("Can you elaborate on that?").isFollowUp, false);
});

test("the question type shapes the prompt in every style", () => {
  const prompt = (
    answerStyle: "cue" | "structure" | "full",
    questionKind: Parameters<typeof buildSystemPrompt>[0]["questionKind"],
  ) => buildSystemPrompt({ mode: "interview", answerStyle, questionKind }).systemPrompt;

  for (const style of ["cue", "structure", "full"] as const) {
    assert.match(prompt(style, { type: "behavioral", isFollowUp: false }), /STAR/);
    assert.match(prompt(style, { type: "system_design", isFollowUp: true }), /trade-off[^]*FOLLOW-UP/);
    assert.match(prompt(style, { type: "general", isFollowUp: false }), /one specific story/);
    assert.doesNotMatch(prompt(style, null), /one specific story|QUESTION TYPE|FOLLOW-UP|\n\n\n/);
  }
  assert.match(prompt("structure", { type: "behavioral", isFollowUp: false }), /Situation:.*\nAction:/);
  assert.match(prompt("structure", { type: "coding", isFollowUp: false }), /Complexity:/);
  assert.match(prompt("structure", null), /Proof:/);
});

test("audio check: levels are measured per channel", () => {
  const { mic, system } = measureLevels(
    encodeStereoPcm16(new Float32Array(100).fill(0.5), new Float32Array(100)),
  );
  assert.ok(Math.abs(mic - 0.5) < 0.001);
  assert.equal(system, 0);
  assert.deepEqual(measureLevels(new ArrayBuffer(0)), { mic: 0, system: 0 });
});

test("coaching: fillers are counted, hesitations are removed from the text", () => {
  for (const [text, count, cleaned] of [
    ["Um, I think, uh, it works.", 2, "I think, it works."],
    ["So, like, we moved it, you know, to Redis.", 2, null],
    ["I like tools like Redis, like you said. Do you know, I mean it.", 0, null],
    ["Uh-huh, the album and the umbrella", 0, null],
    ["Um.", 1, ""],
    ["Ummm, uhh what is a deadlock?", 2, "What is a deadlock?"],
  ] as const) {
    assert.equal(countFillers(text), count, text);
    assert.equal(removeHesitations(text), cleaned ?? text);
  }
});

test("coaching: tracks pace and length of one answer at a time", () => {
  const say = (now: number, words: number, spokenSeconds: number, isFinal = true) =>
    trackAnswer("s", { text: "word ".repeat(words), isFinal, spokenSeconds }, now);

  // Interim results move the timer, but their words are not counted twice.
  assert.deepEqual(say(102_000, 5, 2, false), { elapsedMs: 2000, wordsPerMinute: null, fillers: 0 });
  assert.equal(say(104_000, 10, 4).wordsPerMinute, null, "too short to tell");
  // The two seconds of silence in between do not slow the pace down.
  assert.deepEqual(say(110_000, 10, 4), { elapsedMs: 10_000, wordsPerMinute: 150, fillers: 0 });

  trackInterviewerSpeech("s", "Right, I see.");
  assert.equal(say(112_000, 2, 1).elapsedMs, 12_000, "a short remark changes nothing");
  trackInterviewerSpeech("s", "And how did you test it?");
  assert.equal(say(118_000, 4, 2).elapsedMs, 2000, "a question starts a new answer");
  assert.equal(say(140_000, 4, 2).elapsedMs, 2000, "so does a long silence");
  assert.deepEqual(getSpeakingTotals("s"), {
    speakingSeconds: 13,
    wordsPerMinute: 138,
    longestAnswerSeconds: 12,
    fillerCount: 0,
  });
  clearCoaching("s");
  assert.equal(getSpeakingTotals("s"), null);
});

test("knowledge: finds the passage that answers a question", () => {
  const filler = Array.from(
    { length: 200 },
    (_, i) => `## Release ${i}\n\nVersion ${i} improves the dashboard for every customer and fixes export bugs.`,
  ).join("\n\n");
  const index = buildKnowledgeIndex([
    { title: "changelog.md", text: filler },
    {
      title: "pricing_2027.pdf",
      text: "## Team plan\n\nCosts $29 per seat each month.\n\n## Enterprise plan\n\nCosts $79 per seat each month, with a 15% discount for annual billing.\n\n## Security\n\nData is encrypted at rest with AES-256. We are SOC 2 Type II certified.",
    },
  ])!;
  const best = (question: string, previous?: string) =>
    findPassages(index, question, previous)[0]?.text ?? "";

  assert.match(best("How much is the enterprise plan?"), /^## Enterprise plan\n.*\$79/);
  assert.match(best("Are you SOC 2 certified?"), /SOC 2/);
  assert.match(best("And with annual billing?", "How much is the enterprise plan?"), /15%/);
  assert.equal(findPassages(index, "Hello there, nice to meet you").length, 0);

  const context = buildKnowledgeContext(index, "What does the enterprise plan cost?");
  assert.match(context, /\[pricing_2027\.pdf\]/);
  assert.ok(context.length < 6000);
  assert.match(buildKnowledgeContext(index, "Hello"), /Nothing in the documents/);
  const small = buildKnowledgeIndex([{ title: "data.md", text: "Retention: 30 days." }])!;
  assert.match(buildKnowledgeContext(small, "How long do you store things?"), /30 days/);
  assert.equal(buildKnowledgeIndex([]), null);
});

test("knowledge: passages are short and keep their heading", () => {
  const passages = splitIntoPassages(
    `# Refunds\n\n${"Refunds take five days to arrive. ".repeat(80)}\n\n# Empty\n\n# Support\n\nOpen all day.`,
  );
  assert.ok(passages.length > 3);
  for (const passage of passages.slice(0, -1)) {
    assert.ok(passage.startsWith("# Refunds"));
    assert.ok(passage.length <= 950);
  }
  assert.equal(passages.at(-1), "# Support\nOpen all day.");
});
