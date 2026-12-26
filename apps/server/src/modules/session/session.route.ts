import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { validateSchema } from "../../utils/validate.js";
import { authMiddleware } from "../../middleware/auth.js";
import { assertSessionOwner } from "./ownership.js";
import {
  createSessionController,
  endSessionController,
  getSessionController,
  getUserSessionsController,
  getActiveSessionController,
  deleteSessionController,
  regenerateSummaryController,
} from "./controller.js";

const createSessionSchema = z.object({
  mode: z.string().optional(),
  goalId: z.string().nullish(),
});

export async function sessionRoutes(app: FastifyInstance) {
  // 1. POST: /api/session/create
  app.post(
    "/create",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const { mode, goalId } = validateSchema(
        createSessionSchema,
        request.body ?? {},
      );
      const validMode = mode === "MEETING" ? "MEETING" : "INTERVIEW";

      const session = await createSessionController(
        request.user!.userId,
        validMode,
        goalId ?? undefined,
      );

      return {
        success: true,
        session,
      };
    },
  );

  // 2. POST: /api/session/end/:sessionId
  app.post(
    "/end/:sessionId",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const { sessionId } = request.params as {
        sessionId: string;
      };

      await assertSessionOwner(sessionId, request.user!.userId);

      const session = await endSessionController(sessionId);

      return {
        success: true,
        session,
      };
    },
  );

  // 3. GET: /api/session/active
  app.get(
    "/active",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const session = await getActiveSessionController(request.user!.userId);

      return {
        success: true,
        session,
      };
    },
  );

  // 4. GET: /api/session/user/all
  app.get(
    "/user/all",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const sessions = await getUserSessionsController(request.user!.userId);

      return {
        success: true,
        sessions,
      };
    },
  );

  // 5. POST: /api/session/:sessionId/summary
  app.post(
    "/:sessionId/summary",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const { sessionId } = request.params as { sessionId: string };
      await assertSessionOwner(sessionId, request.user!.userId);

      const session = await regenerateSummaryController(sessionId);
      return {
        success: true,
        session,
      };
    },
  );

  // 6. DELETE: /api/session/:sessionId
  app.delete(
    "/:sessionId",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const { sessionId } = request.params as { sessionId: string };
      await assertSessionOwner(sessionId, request.user!.userId);

      await deleteSessionController(sessionId);
      return {
        success: true,
      };
    },
  );

  // 7. GET: /api/session/:sessionId
  app.get(
    "/:sessionId",
    {
      preHandler: authMiddleware,
    },
    async (request) => {
      const { sessionId } = request.params as {
        sessionId: string;
      };

      await assertSessionOwner(sessionId, request.user!.userId);
      const session = await getSessionController(sessionId);

      return {
        success: true,
        session,
      };
    },
  );
}
