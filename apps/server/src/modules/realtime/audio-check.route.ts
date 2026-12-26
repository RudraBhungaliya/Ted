import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../../middleware/auth.js";
import { checkDeepgramConnection } from "./deepgram.js";

export async function audioCheckRoute(app: FastifyInstance) {
  // A failed check is a normal result, so it is not an HTTP error.
  app.post("/check", { preHandler: authMiddleware }, async () => ({
    success: true,
    transcription: await checkDeepgramConnection(),
  }));
}
