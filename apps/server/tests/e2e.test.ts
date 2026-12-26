/**
 * End-to-end check against real PostgreSQL + Redis + Fastify, with local mocks
 * for the AI and speech providers. See "Testing" in the README.
 *
 * Uses its own database (E2E_DATABASE_URL, by default DATABASE_URL with an
 * "_e2e" suffix) and Redis index 15, so development data is never touched.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import { e2eDatabaseUrl, serverDir } from "./database.js";
import { startMocks } from "./mocks.js";

const GRACE_MS = 1200;
const FIRST_TOKEN_TIMEOUT_MS = 700;
const WEBHOOK_SECRET = "e2e_webhook_secret";
const KEY_SECRET = "e2e_key_secret";

process.env.DATABASE_URL = e2eDatabaseUrl();
const { db } = await import("../src/db/client.js");

const PORT = 4100;
const API = `http://127.0.0.1:${PORT}`;
const UNCONFIGURED_API = `http://127.0.0.1:${PORT + 1}`;
const mocks = await startMocks();
const servers: ChildProcess[] = [];
const logs: string[] = [];

async function startServer(port: number, env: Record<string, string>) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/app.ts"], {
    cwd: serverDir,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: String(port),
      REDIS_URL: "redis://localhost:6379/15",
      JWT_SECRET: "e2e_secret_e2e_secret_e2e_secret_e2e",
      GEMINI_API_KEY: "e2e-gemini-key",
      GOOGLE_GEMINI_BASE_URL: mocks.url,
      XAI_API_KEY: "e2e-xai-key",
      XAI_API_BASE_URL: mocks.url,
      DEEPGRAM_API_KEY: "e2e-deepgram-key",
      DEEPGRAM_API_BASE_URL: `${mocks.url}/v1`,
      AI_FIRST_TOKEN_TIMEOUT_MS: String(FIRST_TOKEN_TIMEOUT_MS),
      REALTIME_DISCONNECT_GRACE_MS: String(GRACE_MS),
      SESSION_QUOTA_ENABLED: "true",
      ...env,
    },
  });
  servers.push(child);
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));

  await until(async () => {
    if (child.exitCode !== null) throw new Error(`Server exited:\n${logs.join("")}`);
    return (await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok;
  }, 15000);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => unknown, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Condition not met in time: ${check}`);
    }
    await sleep(20);
  }
}

type User = { id: string; token: string; email: string };
const createdEmails: string[] = [];

async function call(
  path: string,
  options: { token?: string; body?: unknown; method?: string; headers?: Record<string, string>; api?: string } = {},
) {
  const { token, body, headers, api = API } = options;
  const res = await fetch(api + path, {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body:
      body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, json: (await res.json()) as any };
}

async function signup(name: string): Promise<User> {
  const email = `${name}-${crypto.randomUUID()}@e2e.test`;
  createdEmails.push(email);
  const { status, json } = await call("/api/auth/signup", {
    body: { name: "E2E User", email, password: "password123" },
  });
  assert.equal(status, 200);
  assert.equal(json.data.user.password, undefined, "password hash must not leak");
  return { id: json.data.user.id, token: json.data.accessToken, email };
}

async function createSession(user: User): Promise<string> {
  const { status, json } = await call("/api/session/create", {
    token: user.token,
    body: { mode: "INTERVIEW" },
  });
  assert.equal(status, 200, json.message);
  return json.session.id;
}

/** A minimal realtime client that records everything it receives. */
async function connect(token: string | null, sessionId: string, options: { micTriggersAi?: boolean; origin?: string } = {}) {
  const socket = new WebSocket(
    `ws://127.0.0.1:${PORT}/realtime${token ? `?token=${token}` : ""}`,
    { origin: options.origin ?? "http://localhost:3000" },
  );
  const events: Array<{ event: string; payload: any }> = [];
  const client = {
    socket,
    events,
    closeCode: null as number | null,
    send: (event: string, payload: object = {}) =>
      socket.send(JSON.stringify({ event, payload })),
    of: (event: string) => events.filter((e) => e.event === event),
    answer: () => client.of("ai.token").map((e) => e.payload.token).join(""),
  };
  socket.on("message", (data) => events.push(JSON.parse(String(data))));
  socket.on("close", (code) => (client.closeCode = code));
  await new Promise((resolve) => socket.once("open", resolve));
  client.send("session.start", { sessionId, micTriggersAi: options.micTriggersAi });
  await until(() => client.of("connection.connected").length || client.closeCode !== null);
  return client;
}

const sessionStatus = async (id: string) =>
  (await db.session.findUnique({ where: { id } }))?.status;

before(async () => {
  await Promise.all([
    startServer(PORT, {
      RAZORPAY_KEY_ID: "rzp_test_e2e123",
      RAZORPAY_KEY_SECRET: KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    }),
    startServer(PORT + 1, {
      RAZORPAY_KEY_ID: "rzp_test_placeholder_key_id",
      RAZORPAY_KEY_SECRET: "placeholder_secret_key",
      RAZORPAY_WEBHOOK_SECRET: "placeholder_webhook_secret",
    }),
  ]);
});

after(async () => {
  servers.forEach((server) => server.kill());
  await db.user.deleteMany({ where: { email: { in: createdEmails } } });
  await db.$disconnect();
  mocks.close();
});

test("auth: signup, me, logout, revocation, login", async () => {
  assert.deepEqual((await call("/health")).json, { status: "ok" });

  const user = await signup("auth");
  const me = await call("/api/auth/me", { token: user.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.data.email, user.email);
  assert.equal(me.json.data.quota.maxSessions, 3);
  assert.equal(me.json.data.quota.remainingSessions, 3);

  assert.equal((await call("/api/auth/me")).status, 401);
  assert.equal((await call("/api/auth/me", { token: "garbage" })).status, 401);
  assert.equal(
    (await call("/api/auth/signup", { body: { name: "x", email: "nope", password: "1" } })).status,
    400,
  );

  const login = () =>
    call("/api/auth/login", { body: { email: user.email, password: "password123" } });
  const { refreshToken } = (await login()).json.data;
  assert.equal((await call("/api/auth/me", { token: refreshToken })).status, 401);

  assert.equal((await call("/api/auth/logout", { method: "POST", token: user.token })).status, 200);
  assert.equal((await call("/api/auth/me", { token: user.token })).status, 401);

  const again = await login();
  assert.equal(again.status, 200);
  assert.equal((await call("/api/auth/me", { token: again.json.data.accessToken })).status, 200);
  assert.equal(
    (await call("/api/auth/me", { token: user.token })).status,
    401,
    "a new login must not revive old tokens",
  );
  // Replaying the old logout must not sign out the new login.
  await call("/api/auth/logout", { method: "POST", token: user.token });
  assert.equal((await call("/api/auth/me", { token: again.json.data.accessToken })).status, 200);

  assert.equal(
    (await call("/api/auth/login", { body: { email: user.email, password: "wrong-password" } })).status,
    401,
  );
});

test("cors: only known origins get credentials", async () => {
  const allowed = async (origin: string) =>
    (await call("/health", { headers: { origin } })).headers.get("access-control-allow-origin");
  assert.equal(await allowed("http://localhost:3000"), "http://localhost:3000");
  assert.equal(await allowed("app://ted"), "app://ted");
  assert.equal(await allowed("https://evil.example"), null);

  const preflight = await fetch(`${API}/api/session/x`, {
    method: "OPTIONS",
    headers: { origin: "http://localhost:3000", "access-control-request-method": "DELETE" },
  });
  assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
  assert.match(preflight.headers.get("access-control-allow-methods")!, /DELETE/);
});

test("billing: signatures, idempotent activation, configuration guard", async () => {
  const user = await signup("billing");
  const plans = await call("/api/billing/plans");
  const plan = plans.json.data.find((p: any) => p.id === "monthly-premium");
  assert.ok(plan);
  assert.equal((await call("/api/billing/usage")).status, 401);
  assert.equal((await call("/api/billing/usage", { token: user.token })).json.data.isPremium, false);
  assert.deepEqual((await call("/api/billing/config")).json.data, {
    configured: true,
    testMode: true,
    razorpayKeyId: "rzp_test_e2e123",
  });
  assert.equal((await call("/api/billing/order", { token: user.token, body: {} })).status, 400);
  assert.equal(
    (await call("/api/billing/order", { token: user.token, body: { planId: "nope" } })).status,
    404,
  );

  const newOrder = async (suffix: string) => {
    const razorpayOrderId = `order_${suffix}_${user.id}`;
    await db.order.create({
      data: { userId: user.id, planId: plan.id, amount: plan.price, currency: "INR", razorpayOrderId },
    });
    return razorpayOrderId;
  };
  const webhook = (event: string, orderId: string, paymentId: string, secret = WEBHOOK_SECRET) => {
    // Spacing that JSON.stringify would not reproduce: proves the raw body is used.
    const body = `{ "event":"${event}",  "payload": {"payment":{"entity":{"id":"${paymentId}","order_id":"${orderId}"}},"order":{"entity":{"id":"${orderId}"}}} }`;
    const signature = crypto.createHmac("sha256", secret).update(body).digest("hex");
    return call("/api/billing/webhook", { body, headers: { "x-razorpay-signature": signature } });
  };
  const daysLeft = async () => {
    const sub = await db.subscription.findUniqueOrThrow({ where: { userId: user.id } });
    return Math.round((sub.expiresAt!.getTime() - Date.now()) / 86_400_000);
  };

  const order = await newOrder("a");
  assert.equal((await webhook("payment.captured", order, "pay_a", "wrong")).status, 401);
  assert.equal((await call("/api/billing/webhook", { body: { event: "x" } })).status, 401);
  assert.equal((await call("/api/billing/webhook", { body: "{broken" })).status, 400);
  assert.equal(await db.subscription.count({ where: { userId: user.id } }), 0);

  // Webhooks, retries and the checkout callback all arrive at the same time.
  const paymentId = `pay_a_${user.id}`;
  const verify = (token: string, signature?: string) =>
    call("/api/billing/verify", {
      token,
      body: {
        razorpayOrderId: order,
        razorpayPaymentId: paymentId,
        razorpaySignature:
          signature ??
          crypto.createHmac("sha256", KEY_SECRET).update(`${order}|${paymentId}`).digest("hex"),
      },
    });
  const results = await Promise.all([
    webhook("payment.captured", order, paymentId),
    webhook("order.paid", order, paymentId),
    webhook("payment.captured", order, paymentId),
    verify(user.token),
  ]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200]);
  assert.equal(results.filter((r) => r.json.status === "activated").length, 1);
  assert.equal((await webhook("order.paid", order, paymentId)).json.status, "already_processed");
  assert.equal(await daysLeft(), plan.durationDays);
  assert.equal(await db.payment.count({ where: { userId: user.id } }), 1);

  // Two different orders do add up.
  const [b, c] = [await newOrder("b"), await newOrder("c")];
  await Promise.all([
    webhook("payment.captured", b, `pay_b_${user.id}`),
    webhook("payment.captured", c, `pay_c_${user.id}`),
  ]);
  assert.equal(await daysLeft(), plan.durationDays * 3);
  assert.equal((await call("/api/billing/usage", { token: user.token })).json.data.maxSessions, 250);

  assert.equal((await verify(user.token, "00")).status, 400);
  const other = await signup("billing-other");
  assert.equal((await verify(other.token)).status, 404);
  assert.equal((await webhook("payment.captured", "order_unknown", "pay_x")).json.status, "order_not_found");
  assert.equal((await webhook("refund.created", order, "pay_x")).json.status, "ignored");

  // Template credentials: helpful 503, and nobody can sign with the known value.
  const guarded = await call("/api/billing/order", {
    api: UNCONFIGURED_API,
    token: user.token,
    body: { planId: plan.id },
  });
  assert.equal(guarded.status, 503);
  assert.match(guarded.json.message, /RAZORPAY_KEY_ID/);
  assert.equal(
    (await call("/api/billing/config", { api: UNCONFIGURED_API })).json.data.razorpayKeyId,
    null,
  );
  const forgedBody = '{"event":"payment.captured"}';
  const forged = await call("/api/billing/webhook", {
    api: UNCONFIGURED_API,
    body: forgedBody,
    headers: {
      "x-razorpay-signature": crypto
        .createHmac("sha256", "placeholder_webhook_secret")
        .update(forgedBody)
        .digest("hex"),
    },
  });
  assert.equal(forged.status, 503);
});

test("ownership: 401 signed out, 403 wrong owner, 404 missing", async () => {
  const [owner, stranger] = await Promise.all([signup("owner"), signup("stranger")]);
  const id = await createSession(owner);
  const requests = (sessionId: string) =>
    [
      ["GET", `/api/session/${sessionId}`],
      ["GET", `/api/transcript/${sessionId}`],
      ["POST", `/api/session/${sessionId}/summary`],
      ["POST", `/api/session/end/${sessionId}`],
      ["DELETE", `/api/session/${sessionId}`],
      ["POST", "/api/screen/analyze", { sessionId, ocrText: "x" }],
    ] as const;

  for (const [method, path, body] of requests(id)) {
    assert.equal((await call(path, { method, body })).status, 401, path);
    assert.equal((await call(path, { method, body, token: stranger.token })).status, 403, path);
  }
  for (const [method, path, body] of requests("missing")) {
    assert.equal((await call(path, { method, body, token: owner.token })).status, 404, path);
  }
  for (const path of ["/api/analytics/dashboard", "/api/session/user/all", "/api/billing/subscription"]) {
    assert.equal((await call(path)).status, 401, path);
  }
  assert.equal(await sessionStatus(id), "ACTIVE");
});

test("full session: realtime prompt, screen, transcript, summary, quota, delete", async () => {
  const user = await signup("flow");
  const id = await createSession(user);

  const analyze = (ocrText: string, image?: string) =>
    call("/api/screen/analyze", { token: user.token, body: { sessionId: id, ocrText, image } });

  const client = await connect(user.token, id);
  assert.equal((await analyze("plain")).json.analysis.headline, "Gemini headline");
  assert.equal((await analyze("FENCED")).json.analysis.headline, "Gemini headline");
  assert.equal((await analyze("GEMINI_MALFORMED")).json.analysis.headline, "Grok headline");
  const raw = await analyze("GEMINI_MALFORMED GROK_MALFORMED raw text");
  assert.equal(raw.status, 200);
  assert.equal(raw.json.analysis.analysis, "GEMINI_MALFORMED GROK_MALFORMED raw text");
  assert.equal((await analyze("")).status, 400);
  const bigImage = `data:image/jpeg;base64,${"A".repeat(3_000_000)}`;
  assert.equal((await analyze("SCREEN_MARKER", bigImage)).status, 200, "full-size screenshots fit");

  client.send("ai.prompt", { text: "What is a mutex?" });
  await until(() => client.of("ai.end").length === 1);
  assert.equal(client.answer(), "Gemini answer");
  const sent = mocks.stats.lastGeminiBody;
  assert.match(JSON.stringify(sent.systemInstruction), /SCREEN_MARKER/);
  assert.equal(JSON.stringify(sent.contents).match(/What is a mutex/g)!.length, 1);

  const transcript = await call(`/api/transcript/${id}`, { token: user.token });
  assert.deepEqual(
    transcript.json.data.map((t: any) => t.text),
    ["What is a mutex?", "Gemini answer"],
  );

  const summary = await call(`/api/session/${id}/summary`, { method: "POST", token: user.token });
  assert.equal(summary.json.session.summary.overview, "Gemini overview");
  assert.equal(summary.json.session.analytics.communicationScore, 77);
  assert.equal(summary.json.session.analytics.technicalScore, 100);

  // A failed regeneration falls through to Grok, then keeps the old summary.
  const poison = (text: string) =>
    db.transcript.create({ data: { sessionId: id, speakerName: "You", speakerType: "USER", text } });
  await poison("GEMINI_MALFORMED");
  const viaGrok = await call(`/api/session/${id}/summary`, { method: "POST", token: user.token });
  assert.equal(viaGrok.json.session.summary.overview, "Grok overview");
  await poison("GROK_MALFORMED");
  const kept = await call(`/api/session/${id}/summary`, { method: "POST", token: user.token });
  assert.equal(kept.json.session.summary.overview, "Grok overview");

  // Ending over REST releases the socket and Deepgram, and counts only once.
  await Promise.all(
    [1, 2, 3].map(() => call(`/api/session/end/${id}`, { method: "POST", token: user.token })),
  );
  await until(() => client.closeCode === 1000);
  assert.equal(client.of("session.end").length, 1);
  await until(async () => (await db.usage.findUnique({ where: { userId: user.id } }))?.totalMinutes === 1);

  const dashboard = await call("/api/analytics/dashboard", { token: user.token });
  assert.equal(dashboard.json.global.sessionsCompleted, 1);
  assert.equal(dashboard.json.sessions[0].id, id);

  const ended = await connect(user.token, id);
  assert.equal(ended.closeCode, 4403, "ended sessions cannot be resumed");

  // One session used; of five parallel requests only two may pass.
  const attempts = await Promise.all(
    Array.from({ length: 5 }, () =>
      call("/api/session/create", { token: user.token, body: { mode: "MEETING" } }),
    ),
  );
  assert.deepEqual(attempts.map((a) => a.status).sort(), [200, 200, 400, 400, 400]);
  assert.match(attempts.find((a) => a.status === 400)!.json.message, /3 of 3/);

  assert.equal((await call(`/api/session/${id}`, { method: "DELETE", token: user.token })).status, 200);
  assert.equal((await call(`/api/session/${id}`, { token: user.token })).status, 404);
});

/** The smallest useful PDF: one page with one line of text. */
function makePdf(text: string): Uint8Array<ArrayBuffer> {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

test("goals: PDF import, ownership, grounded answers and answer styles", async () => {
  const [user, stranger] = await Promise.all([signup("goals"), signup("goals-other")]);
  const { token } = user;

  const extract = async (body: BodyInit, auth = token) => {
    const res = await fetch(`${API}/api/goals/extract-pdf`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth}`, "content-type": "application/pdf" },
      body,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const pdf = await extract(makePdf("Cut Redis latency by 43 percent at Acme"));
  assert.equal(pdf.status, 200, pdf.json.message);
  assert.equal(pdf.json.data.text, "Cut Redis latency by 43 percent at Acme");
  assert.equal((await extract("not a pdf")).status, 400);
  assert.equal((await extract("%PDF-1.4 broken")).status, 400);
  assert.equal((await extract(makePdf("x"), "garbage")).status, 401);
  assert.equal((await extract(new Uint8Array(5 * 1024 * 1024 + 1))).status, 413);

  assert.equal((await call("/api/goals")).status, 401);
  assert.equal((await call("/api/goals", { token, body: { title: " " } })).status, 400);
  assert.equal(
    (await call("/api/goals", { token, body: { title: "x", resume: "a".repeat(30_001) } })).status,
    400,
  );
  const created = await call("/api/goals", {
    token,
    body: { title: "Backend at Acme", resume: "draft\0", jobDescription: "Needs caching skills" },
  });
  assert.equal(created.status, 200, created.json.message);
  const goalId = created.json.data.id;
  const input = {
    title: "Backend at Acme",
    resume: pdf.json.data.text,
    jobDescription: "Needs caching skills",
    stories: "",
  };
  for (const auth of [stranger.token, undefined]) {
    const expected = auth ? 403 : 401;
    assert.equal(
      (await call(`/api/goals/${goalId}`, { method: "PUT", token: auth, body: input })).status,
      expected,
    );
    assert.equal(
      (await call(`/api/goals/${goalId}`, { method: "DELETE", token: auth })).status,
      expected,
    );
  }
  const startWith = (auth: string, id: string) =>
    call("/api/session/create", { token: auth, body: { mode: "INTERVIEW", goalId: id } });
  assert.equal((await startWith(stranger.token, goalId)).status, 403);
  assert.equal((await startWith(token, "missing")).status, 404);
  assert.equal(
    (await call(`/api/goals/${goalId}`, { method: "PUT", token, body: input })).status,
    200,
  );
  assert.equal((await call("/api/goals", { token })).json.data.length, 1);
  assert.equal((await call("/api/goals", { token: stranger.token })).json.data.length, 0);

  const session = await startWith(token, goalId);
  assert.equal(session.status, 200, session.json.message);
  const client = await connect(token, session.json.session.id);
  const ask = async (text: string) => {
    const done = client.of("ai.end").length;
    client.send("ai.prompt", { text });
    await until(() => client.of("ai.end").length > done);
    const { systemInstruction, generationConfig } = mocks.stats.lastGeminiBody;
    return {
      system: JSON.stringify(systemInstruction),
      maxTokens: generationConfig.maxOutputTokens,
    };
  };

  const cue = await ask("How do you make Redis fast?");
  assert.match(cue.system, /Cut Redis latency by 43 percent/);
  assert.match(cue.system, /Needs caching skills/);
  assert.match(cue.system, /Exactly 3 lines/, "cue is the default");

  client.send("session.updateConfig", { answerStyle: "structure" });
  const structure = await ask("And how would you measure it?");
  assert.match(structure.system, /Approach:/);
  assert.doesNotMatch(structure.system, /Exactly 3 lines/);

  client.send("session.updateConfig", { answerStyle: "full" });
  client.send("session.updateConfig", { answerStyle: "nonsense" });
  const full = await ask("What would you do differently?");
  assert.match(full.system, /word for word/);
  assert.ok(cue.maxTokens < structure.maxTokens && structure.maxTokens < full.maxTokens);

  const kind = () => client.of("ai.start").at(-1)!.payload.questionKind;
  assert.match((await ask("Tell me about a time you failed.")).system, /STAR/);
  assert.deepEqual(kind(), { type: "behavioral", isFollowUp: false });
  assert.match((await ask("What was the outcome?")).system, /STAR[^]*FOLLOW-UP/);
  assert.deepEqual(kind(), { type: "behavioral", isFollowUp: true });
  client.send("session.updateMode", { mode: "meeting" });
  assert.doesNotMatch((await ask("Design a URL shortener.")).system, /QUESTION TYPE/);
  assert.equal(kind(), null, "meetings are not classified");

  // The live session keeps its copy, and the stored one just loses the link.
  assert.equal((await call(`/api/goals/${goalId}`, { method: "DELETE", token })).status, 200);
  assert.equal(await sessionStatus(session.json.session.id), "ACTIVE");
  client.send("session.end");
  await until(() => client.closeCode !== null && mocks.deepgram.open.size === 0);
});

test("knowledge: documents are private, limited and used in answers", async () => {
  const [user, stranger] = await Promise.all([signup("docs"), signup("docs-other")]);
  const { token } = user;
  const goal = async (auth: string, title: string) =>
    (await call("/api/goals", { token: auth, body: { title } })).json.data.id as string;
  const [goalId, otherGoalId] = [await goal(token, "Acme sales"), await goal(token, "Other")];
  const path = `/api/goals/${goalId}/documents`;
  const add = (body: object, auth: string | undefined = token) => call(path, { token: auth, body });

  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { token: stranger.token })).status, 403);
  assert.equal((await add({ title: "x", text: "y" }, stranger.token)).status, 403);
  assert.equal((await add({ title: "x", text: " \0 " })).status, 400);
  assert.equal((await add({ title: "x", text: "a".repeat(100_001) })).status, 400);

  const added = await add({ title: "pricing.md", text: "# Enterprise\n\nCosts $79 per seat each month." });
  assert.equal(added.status, 200, added.json.message);
  assert.equal(added.json.data.text, undefined, "the list does not carry the text");
  const documentPath = `${path}/${added.json.data.id}`;
  for (const [target, auth, status] of [
    [documentPath, stranger.token, 403],
    [`/api/goals/${otherGoalId}/documents/${added.json.data.id}`, token, 404],
  ] as const) {
    assert.equal((await call(target, { method: "DELETE", token: auth })).status, status);
  }

  // Parallel uploads cannot get past the limit.
  const rest = await Promise.all(
    Array.from({ length: 12 }, (_, i) => add({ title: `d${i}`, text: `Note ${i} about holidays` })),
  );
  assert.equal(rest.filter((r) => r.status === 200).length, 9);
  assert.equal((await call(path, { token })).json.data.length, 10);

  const session = await call("/api/session/create", { token, body: { mode: "MEETING", goalId } });
  const client = await connect(token, session.json.session.id);
  const ask = async (text: string) => {
    const done = client.of("ai.end").length;
    client.send("ai.prompt", { text });
    await until(() => client.of("ai.end").length > done);
    return JSON.stringify(mocks.stats.lastGeminiBody.systemInstruction);
  };
  assert.match(await ask("What does the enterprise plan cost?"), /\[pricing\.md\].*\$79 per seat/);
  const unknown = await ask("Zebra?");
  assert.match(unknown, /NEVER guess/);
  client.send("session.end");
  await until(() => client.closeCode !== null && mocks.deepgram.open.size === 0);

  assert.equal((await call(documentPath, { method: "DELETE", token })).status, 200);
  assert.equal((await call(`/api/goals/${goalId}`, { method: "DELETE", token })).status, 200);
});

test("screen: solves a coding problem over the live session", async () => {
  const [user, stranger] = await Promise.all([signup("solve"), signup("solve-other")]);
  const id = await createSession(user);
  const image = `data:image/jpeg;base64,${"A".repeat(2_000_000)}`;
  const solve = (body: object, auth: string | undefined = user.token) =>
    call("/api/screen/solve", { token: auth, body: { sessionId: id, ...body } });

  assert.equal((await solve({ ocrText: "x" })).status, 409, "needs a live session");
  const client = await connect(user.token, id);
  assert.equal(
    (await call("/api/screen/solve", { body: { sessionId: id, ocrText: "x" } })).status,
    401,
  );
  assert.equal((await solve({ ocrText: "x" }, stranger.token)).status, 403);
  assert.equal((await solve({})).status, 400);
  assert.equal((await solve({ image: "data:text/html;base64,AAAA" })).status, 400);

  // The hotkey replaces an answer that is still running.
  client.send("ai.prompt", { text: "SLOW answer" });
  await until(() => client.of("ai.token").length >= 2);
  assert.equal((await solve({ image, ocrText: "Two Sum CODE_ANSWER" })).status, 200);
  await until(() => client.of("ai.end").length === 1);
  await sleep(300); // No leftovers from the replaced answer
  assert.equal(client.of("ai.start").length, 2);
  assert.equal(client.of("ai.end").length, 1);
  assert.deepEqual(client.of("ai.start")[1]!.payload.questionKind, {
    type: "coding",
    isFollowUp: false,
  });
  const second = client.events.slice(client.events.indexOf(client.of("ai.start")[1]!));
  const solution = second
    .filter((e) => e.event === "ai.token")
    .map((e) => e.payload.token)
    .join("");
  assert.match(solution, /^Approach: .*\n```python\ndef two_sum[^]*```\nComplexity: /);

  const body = mocks.stats.lastGeminiBody;
  assert.equal(body.contents.at(-1).parts[1].inlineData.mimeType, "image/jpeg");
  assert.match(body.contents.at(-1).parts[0].text, /Two Sum/);
  assert.match(JSON.stringify(body.systemInstruction), /solve the coding problem/);
  assert.ok(
    body.generationConfig.maxOutputTokens - body.generationConfig.thinkingConfig.thinkingBudget >= 1000,
    "thinking must not eat the room for the code",
  );

  // A spoken follow-up is a normal answer again and knows the problem.
  client.send("ai.prompt", { text: "What is the time complexity of that?" });
  await until(() => client.of("ai.end").length === 2);
  assert.match(JSON.stringify(mocks.stats.lastGeminiBody.systemInstruction), /Two Sum/);
  assert.match(JSON.stringify(mocks.stats.lastGeminiBody.contents), /def two_sum/);
  assert.match(JSON.stringify(mocks.stats.lastGeminiBody.systemInstruction), /Exactly 3 lines/);

  // Grok cannot see the image, so it gets the text.
  await solve({ image, ocrText: "HANG Three Sum" });
  await until(() => client.of("ai.end").length === 3);
  assert.match(JSON.stringify(mocks.stats.lastGrokBody.messages), /Three Sum/);
  assert.ok(!JSON.stringify(mocks.stats.lastGrokBody).includes("base64"));

  client.send("session.end");
  await until(() => client.closeCode !== null && mocks.deepgram.open.size === 0);
});

test("audio check: measures the speech service or says what is wrong", async () => {
  const user = await signup("audio-check");
  const check = (token?: string, api = API) =>
    call("/api/audio/check", { method: "POST", token, api });

  assert.equal((await check()).status, 401);
  const { transcription } = (await check(user.token)).json;
  assert.equal(transcription.ok, true);
  assert.ok(transcription.latencyMs >= 0 && transcription.latencyMs < 2000);
  await until(() => mocks.deepgram.open.size === 0);

  mocks.deepgram.refuse = true;
  const refused = await check(user.token);
  mocks.deepgram.refuse = false;
  assert.equal(refused.status, 200);
  assert.equal(refused.json.transcription.ok, false);
  assert.match(refused.json.transcription.message, /DEEPGRAM_API_KEY/);
});

test("coaching: counts fillers and keeps them out of the transcript", async () => {
  const user = await signup("coaching");
  const id = await createSession(user);
  const client = await connect(user.token, id);
  await until(() => mocks.deepgram.open.size === 1);

  mocks.deepgram.say(0, "Um, I would use a queue, uh, here.", [
    { start: 10, end: 10.4 },
    { start: 15.5, end: 16 },
  ]);
  await until(() => client.of("coaching.update").length === 1);
  assert.deepEqual(client.of("coaching.update")[0]!.payload.coaching, {
    elapsedMs: 6000,
    wordsPerMinute: 60,
    fillers: 2,
  });
  await until(() => client.of("transcript.final").length === 1);
  assert.equal(client.of("transcript.final")[0]!.payload.text, "I would use a queue, here.");

  // The interviewer is not coached, and the question ends the answer.
  mocks.deepgram.say(1, "Um, what happens when it fails?");
  await until(() => client.of("ai.end").length === 1);
  assert.equal(client.of("coaching.update").length, 1);
  assert.equal(mocks.stats.lastGeminiBody.contents.at(-1).parts[0].text, "What happens when it fails?");
  mocks.deepgram.say(0, "It retries.", [{ start: 30, end: 31 }]);
  await until(() => client.of("coaching.update").length === 2);
  assert.equal(client.of("coaching.update")[1]!.payload.coaching.elapsedMs, 1000);

  const report = async (sessionId: string) => {
    let session: any;
    // The summary is written last and must keep what was measured.
    await until(async () => {
      session = (await call(`/api/session/${sessionId}`, { token: user.token })).json.session;
      return session.summary && session.analytics?.technicalScore != null;
    });
    return session;
  };
  client.send("session.end");
  await until(() => client.closeCode !== null && mocks.deepgram.open.size === 0);
  const first = await report(id);
  assert.equal(first.analytics.speakingSeconds, 7);
  assert.equal(first.analytics.wordsPerMinute, 69);
  assert.equal(first.analytics.longestAnswerSeconds, 6);
  assert.equal(first.analytics.fillerCount, 2);
  assert.equal(first.previousSpeaking, null);

  // The next session is compared with the first one.
  const nextId = await createSession(user);
  const next = await connect(user.token, nextId);
  await until(() => mocks.deepgram.open.size === 1);
  mocks.deepgram.say(0, "We split the database by customer first.", [{ start: 0, end: 6 }]);
  await until(() => next.of("coaching.update").length === 1);
  next.send("session.end");
  await until(() => next.closeCode !== null && mocks.deepgram.open.size === 0);
  const second = await report(nextId);
  assert.equal(second.analytics.fillerCount, 0);
  assert.equal(second.previousSpeaking.sessions, 1);
  assert.equal(second.previousSpeaking.wordsPerMinute, 69);
  assert.ok(Math.abs(second.previousSpeaking.fillersPerMinute - 2 / (7 / 60)) < 0.01);
});

test("realtime: rejects unauthenticated and foreign sockets", async () => {
  const [owner, stranger] = await Promise.all([signup("ws-owner"), signup("ws-stranger")]);
  const id = await createSession(owner);
  assert.equal((await connect(null, id)).closeCode, 4401);
  assert.equal((await connect("garbage", id)).closeCode, 4401);
  assert.equal((await connect(stranger.token, id)).closeCode, 4403);
  assert.equal(
    (await connect(owner.token, id, { origin: "https://evil.example" })).closeCode,
    4401,
  );
  await call("/api/auth/logout", { method: "POST", token: owner.token });
  assert.equal((await connect(owner.token, id)).closeCode, 4401, "revoked token");
});

test("realtime: audio framing, one answer per question, clean teardown", async () => {
  const user = await signup("audio");
  const id = await createSession(user);
  const streamsBefore = mocks.stats.geminiStreams;
  const client = await connect(user.token, id);
  await until(() => mocks.deepgram.open.size === 1);

  const params = Object.fromEntries(mocks.deepgram.urls.at(-1)!.searchParams);
  assert.equal(mocks.deepgram.urls.at(-1)!.pathname, "/v1/listen");
  for (const [key, value] of Object.entries({
    model: "nova-2", encoding: "linear16", sample_rate: "16000", channels: "2", multichannel: "true", filler_words: "true",
  })) {
    assert.equal(params[key], value, key);
  }

  const bytesBefore = mocks.deepgram.receivedBytes;
  client.socket.send(Buffer.alloc(5460));
  client.socket.send(Buffer.alloc(5461)); // Misaligned, must be dropped
  await until(() => mocks.deepgram.receivedBytes - bytesBefore === 5460);

  // Dual mode: my own voice is transcribed but triggers nothing.
  mocks.deepgram.say(0, "I am just thinking aloud");
  await until(() => client.of("transcript.final").length === 1);
  await sleep(250);
  assert.equal(client.of("ai.start").length, 0);

  // The same question through both channels, in Solo mode, is answered once.
  client.send("session.updateConfig", { micTriggersAi: true });
  await sleep(50);
  mocks.deepgram.say(1, "What is a deadlock?");
  await until(() => client.of("ai.end").length === 1);
  mocks.deepgram.say(0, "What is a deadlock?");
  client.send("session.updateConfig", { micTriggersAi: false });
  client.send("session.updateConfig", { micTriggersAi: true });
  await sleep(300);
  assert.equal(mocks.stats.geminiStreams - streamsBefore, 1);

  // A question asked during an answer is not lost.
  client.send("ai.prompt", { text: "SLOW first" });
  await until(() => client.of("ai.start").length === 2);
  client.send("ai.prompt", { text: "Second question" });
  await until(() => client.of("ai.end").length === 3);
  assert.equal(mocks.stats.geminiStreams - streamsBefore, 3);

  client.send("session.end");
  await until(() => mocks.deepgram.open.size === 0);
  await until(async () => (await sessionStatus(id)) === "COMPLETED");
});

test("realtime: a silent Gemini is aborted before Grok answers", async () => {
  const user = await signup("timeout");
  const client = await connect(user.token, await createSession(user));
  const abortedBefore = mocks.stats.geminiAborted;

  client.send("ai.prompt", { text: "HANG please" });
  await until(() => client.of("ai.end").length === 1);
  assert.equal(client.answer(), "Grok answer");
  assert.equal(client.of("ai.start").length, 1);
  assert.equal(mocks.stats.geminiAborted - abortedBefore, 1);

  // Ending the session also aborts a running request.
  client.send("ai.prompt", { text: "HANG again" });
  await until(() => client.of("ai.start").length === 2);
  await sleep(100);
  const grokBefore = mocks.stats.grokStreams;
  client.send("session.end");
  await until(() => mocks.stats.geminiAborted - abortedBefore === 2, FIRST_TOKEN_TIMEOUT_MS - 200);
  await sleep(200);
  assert.equal(mocks.stats.grokStreams, grokBefore, "no fallback for an ended session");
});

test("realtime: reconnect keeps the session, expiry ends it", async () => {
  const user = await signup("reconnect");
  const id = await createSession(user);
  const first = await connect(user.token, id);
  const streamsBefore = mocks.stats.geminiStreams;

  // Drop the connection in the middle of an answer.
  first.send("ai.prompt", { text: "SLOW answer" });
  await until(() => first.of("ai.token").length === 3);
  first.socket.terminate();
  await until(() => mocks.deepgram.open.size === 0);

  const second = await connect(user.token, id);
  await until(() => second.of("ai.end").length === 1);
  assert.equal(second.answer(), "t0 t1 t2 t3 t4 t5 t6 t7 t8 t9 ");
  assert.equal(mocks.stats.geminiStreams - streamsBefore, 1, "no duplicate turn");

  // A takeover while the old socket still looks alive: its late close must not
  // start the timer that ends the session.
  const third = await connect(user.token, id);
  await until(() => second.closeCode === 4000);
  await sleep(GRACE_MS + 300);
  assert.equal(await sessionStatus(id), "ACTIVE");
  assert.equal(third.closeCode, null);
  assert.equal(mocks.deepgram.open.size, 1);

  third.socket.terminate();
  await sleep(GRACE_MS / 2);
  assert.equal(await sessionStatus(id), "ACTIVE");
  await until(async () => (await sessionStatus(id)) === "COMPLETED");
  assert.equal(mocks.deepgram.open.size, 0);
});

test("realtime: deleting a live session does not crash the server", async () => {
  const user = await signup("delete");
  const id = await createSession(user);
  const client = await connect(user.token, id);
  client.send("ai.prompt", { text: "SLOW answer" });
  await until(() => client.of("ai.token").length > 0);
  mocks.deepgram.say(1, "One last question");
  assert.equal((await call(`/api/session/${id}`, { method: "DELETE", token: user.token })).status, 200);
  await sleep(400);
  assert.equal((await call("/health")).status, 200);
});

test("no unexpected errors were logged", () => {
  const output = logs.join("");
  assert.doesNotMatch(output, /UnhandledPromise|TypeError|ReferenceError/);
  assert.doesNotMatch(output, /postgresql:\/\//, "credentials must not be logged");
});
