import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../../middleware/auth.js";
import { assertSessionOwner } from "../session/ownership.js";
import { analyzeScreenFrame } from "./service.js";

export async function screenRoutes(app: FastifyInstance) {
  app.post(
    "/analyze",
    {
      preHandler: authMiddleware,
      // A full-screen JPEG as base64 exceeds Fastify's 1 MiB default.
      bodyLimit: 10 * 1024 * 1024,
    },
    async (request, reply) => {
      const body = request.body as {
        sessionId?: string;
        transcript?: string;
        image?: string;
        ocrText?: string;
      };

      if (!body?.sessionId || (!body?.image && !body?.ocrText)) {
        return reply.status(400).send({
          success: false,
          message: "sessionId and either image or ocrText are required.",
        });
      }

      await assertSessionOwner(body.sessionId, request.user!.userId);

      const analysis = await analyzeScreenFrame({
        sessionId: body.sessionId,
        transcript: body.transcript ?? "",
        image: body.image ?? "",
        ocrText: body.ocrText ?? "",
      });

      return {
        success: true,
        analysis,
      };
    },
  );
}
