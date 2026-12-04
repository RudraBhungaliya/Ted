import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../../middleware/auth.js";
import { db } from "../../db/client.js";
import { analyzeScreenFrame } from "./service.js";

export async function screenRoutes(app: FastifyInstance) {
  app.post(
    "/analyze",
    {
      preHandler: authMiddleware,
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

      const session = await db.session.findUnique({
        where: { id: body.sessionId },
        select: { userId: true },
      });

      if (!session || session.userId !== request.user!.userId) {
        return reply.status(403).send({
          success: false,
          message: "Forbidden",
        });
      }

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
