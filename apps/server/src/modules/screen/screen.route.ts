import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authMiddleware } from "../../middleware/auth.js";
import { assertSessionOwner } from "../session/ownership.js";
import { ConflictError } from "../../utils/error.js";
import { validateSchema } from "../../utils/validate.js";
import { isSessionLive, solveScreen } from "../realtime/transcript.js";
import { analyzeScreenFrame, parseDataUrl } from "./service.js";

const solveSchema = z
  .object({
    sessionId: z.string().min(1),
    image: z
      .string()
      .regex(/^data:image\/(?:jpeg|png|webp);base64,/, "Unsupported image")
      .optional(),
    ocrText: z.string().trim().max(20_000).default(""),
  })
  .refine((body) => body.image || body.ocrText, "image or ocrText is required");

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

  // The solution arrives on the session's realtime connection, like any answer.
  app.post(
    "/solve",
    {
      preHandler: authMiddleware,
      bodyLimit: 10 * 1024 * 1024,
    },
    async (request) => {
      const { sessionId, image, ocrText } = validateSchema(
        solveSchema,
        request.body,
      );
      await assertSessionOwner(sessionId, request.user!.userId);
      if (!isSessionLive(sessionId)) {
        throw new ConflictError("Start a session before capturing a problem.");
      }

      solveScreen(sessionId, {
        image: image ? parseDataUrl(image) : undefined,
        ocrText,
      }).catch((err) => console.error("Solving the screen failed:", err));

      return { success: true };
    },
  );
}
