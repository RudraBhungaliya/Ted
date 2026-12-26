import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * Local stand-ins for Gemini, xAI and Deepgram. Keywords in the prompt select
 * the behaviour:
 *   HANG             Gemini never answers
 *   SLOW             Gemini streams one token every 150 ms
 *   FENCED           Gemini wraps its JSON in a markdown fence
 *   GEMINI_MALFORMED Gemini's JSON is cut off
 *   GROK_MALFORMED   Grok's JSON is cut off
 */
export async function startMocks() {
  const stats = {
    geminiStreams: 0,
    geminiAborted: 0,
    grokStreams: 0,
    lastGeminiBody: null as any,
    lastGrokBody: null as any,
  };

  const jsonAnswer = (source: string) =>
    JSON.stringify({
      title: `${source} title`,
      headline: `${source} headline`,
      analysis: `${source} analysis`,
      suggestedAction: `${source} action`,
      overview: `${source} overview`,
      keyPoints: ["point"],
      actionItems: ["action"],
      overallScore: 81.6,
      communicationScore: "77/100",
      technicalScore: 150,
    });

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const isStream = /streamGenerateContent/.test(req.url!) || /"stream":true/.test(raw);
    const isGemini = req.url!.includes("gemini");

    if (isGemini && isStream) {
      stats.geminiStreams += 1;
      stats.lastGeminiBody = JSON.parse(raw);
      res.on("close", () => {
        if (!res.writableFinished) stats.geminiAborted += 1;
      });
      const question = JSON.stringify(stats.lastGeminiBody.contents.at(-1));
      if (question.includes("HANG")) return;

      res.writeHead(200, { "content-type": "text/event-stream" });
      const tokens = question.includes("SLOW")
        ? Array.from({ length: 10 }, (_, i) => `t${i} `)
        : question.includes("CODE_ANSWER")
          ? ["Approach: hash map.\n``", "`python\ndef two_sum(nums, target):\n", "    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n```\n", "Complexity: O(n) time, O(n) space."]
          : ["Gemini ", "answer"];
      for (const text of tokens) {
        if (res.destroyed) return;
        res.write(
          `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] } }] })}\n\n`,
        );
        if (question.includes("SLOW")) await new Promise((r) => setTimeout(r, 150));
      }
      res.end();
      return;
    }

    if (isGemini) {
      let text = jsonAnswer("Gemini");
      if (raw.includes("FENCED")) text = "```json\n" + text + "\n```";
      if (raw.includes("GEMINI_MALFORMED")) text = "```json\n" + text.slice(0, 40);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] } }] }));
      return;
    }

    if (isStream) {
      stats.grokStreams += 1;
      stats.lastGrokBody = JSON.parse(raw);
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const content of ["Grok ", "answer"]) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      }
      res.end("data: [DONE]\n\n");
      return;
    }

    let content = jsonAnswer("Grok");
    if (raw.includes("GROK_MALFORMED")) content = content.slice(0, 30);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });

  const deepgram = {
    open: new Set<WebSocket>(),
    urls: [] as URL[],
    receivedBytes: 0,
    refuse: false,
    /** Sends a final transcript on the newest open stream. */
    say(channel: 0 | 1, transcript: string, words?: Array<{ start: number; end: number }>) {
      const socket = [...deepgram.open].at(-1);
      socket!.send(
        JSON.stringify({
          type: "Results",
          channel_index: [channel, 2],
          is_final: true,
          speech_final: true,
          channel: { alternatives: [{ transcript, words }] },
        }),
      );
    },
  };
  const wss = new WebSocketServer({ server, verifyClient: () => !deepgram.refuse });
  wss.on("connection", (socket, req) => {
    deepgram.open.add(socket);
    deepgram.urls.push(new URL(req.url!, "ws://mock"));
    socket.on("message", (data: Buffer, isBinary) => {
      if (isBinary) deepgram.receivedBytes += data.length;
    });
    socket.on("close", () => deepgram.open.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    stats,
    deepgram,
    url: `http://127.0.0.1:${port}`,
    close() {
      wss.clients.forEach((client) => client.terminate());
      server.closeAllConnections();
      server.close();
    },
  };
}
