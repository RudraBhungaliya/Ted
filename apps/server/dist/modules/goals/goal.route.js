import { authMiddleware } from "../../middleware/auth.js";
import { BadRequestError } from "../../utils/error.js";
import { validateSchema } from "../../utils/validate.js";
import { addDocument, createGoal, deleteDocument, deleteGoal, documentSchema, extractPdfText, goalSchema, listDocuments, listGoals, PDF_LIMITS, updateGoal, } from "./goal.service.js";
const MAX_PDF_BYTES = 5 * 1024 * 1024;
export async function goalRoutes(app) {
    // Runs before the body is parsed, so strangers cannot upload files.
    app.addHook("onRequest", authMiddleware);
    // Applies to the routes in this plugin only.
    app.addContentTypeParser("application/pdf", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.get("/", async (request) => ({
        success: true,
        data: await listGoals(request.user.userId),
    }));
    app.post("/", async (request) => ({
        success: true,
        data: await createGoal(request.user.userId, validateSchema(goalSchema, request.body)),
    }));
    app.put("/:goalId", async (request) => ({
        success: true,
        data: await updateGoal(request.params.goalId, request.user.userId, validateSchema(goalSchema, request.body)),
    }));
    app.delete("/:goalId", async (request) => {
        await deleteGoal(request.params.goalId, request.user.userId);
        return { success: true };
    });
    app.get("/:goalId/documents", async (request) => ({
        success: true,
        data: await listDocuments(request.params.goalId, request.user.userId),
    }));
    app.post("/:goalId/documents", async (request) => ({
        success: true,
        data: await addDocument(request.params.goalId, request.user.userId, validateSchema(documentSchema, request.body)),
    }));
    app.delete("/:goalId/documents/:documentId", async (request) => {
        const { goalId, documentId } = request.params;
        await deleteDocument(goalId, documentId, request.user.userId);
        return { success: true };
    });
    app.post("/extract-pdf", { bodyLimit: MAX_PDF_BYTES }, async (request) => {
        if (!Buffer.isBuffer(request.body)) {
            throw new BadRequestError("Upload a PDF file.");
        }
        const limits = request.query.for === "document"
            ? PDF_LIMITS.document
            : PDF_LIMITS.goal;
        return {
            success: true,
            data: { text: await extractPdfText(request.body, limits) },
        };
    });
}
