import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../../middleware/auth.js";
import { db } from "../../db/client.js";
import { getTranscript } from "./service.js";

export async function transcriptRoute(app: FastifyInstance) {
  app.get(
    "/:sessionId",
    {
      preHandler: authMiddleware,
    },
    async (req, reply) => {
      const { sessionId } = req.params as {
        sessionId: string;
      };

      const session = await db.session.findUnique({
        where: { id: sessionId },
        select: { userId: true },
      });

      if (!session) {
        return reply.status(404).send({
          success: false,
          message: "Session not found",
        });
      }

      if (session.userId !== req.user!.userId) {
        return reply.status(403).send({
          success: false,
          message: "Forbidden",
        });
      }

      const transcript = await getTranscript(sessionId);
      return {
        success: true,
        data: transcript,
      };
    },
  );
}
