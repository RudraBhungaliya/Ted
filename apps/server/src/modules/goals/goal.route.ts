import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../../middleware/auth.js";
import { BadRequestError } from "../../utils/error.js";
import { validateSchema } from "../../utils/validate.js";
import {
  createGoal,
  deleteGoal,
  extractPdfText,
  goalSchema,
  listGoals,
  updateGoal,
} from "./goal.service.js";

const MAX_PDF_BYTES = 5 * 1024 * 1024;

type GoalParams = { Params: { goalId: string } };

export async function goalRoutes(app: FastifyInstance) {
  // Runs before the body is parsed, so strangers cannot upload files.
  app.addHook("onRequest", authMiddleware);

  // Applies to the routes in this plugin only.
  app.addContentTypeParser(
    "application/pdf",
    { parseAs: "buffer" },
    (_request, body, done) => done(null, body),
  );

  app.get("/", async (request) => ({
    success: true,
    data: await listGoals(request.user!.userId),
  }));

  app.post("/", async (request) => ({
    success: true,
    data: await createGoal(
      request.user!.userId,
      validateSchema(goalSchema, request.body),
    ),
  }));

  app.put<GoalParams>("/:goalId", async (request) => ({
    success: true,
    data: await updateGoal(
      request.params.goalId,
      request.user!.userId,
      validateSchema(goalSchema, request.body),
    ),
  }));

  app.delete<GoalParams>("/:goalId", async (request) => {
    await deleteGoal(request.params.goalId, request.user!.userId);
    return { success: true };
  });

  app.post(
    "/extract-pdf",
    { bodyLimit: MAX_PDF_BYTES },
    async (request) => {
      if (!Buffer.isBuffer(request.body)) {
        throw new BadRequestError("Upload a PDF file.");
      }
      return { success: true, data: { text: await extractPdfText(request.body) } };
    },
  );
}
