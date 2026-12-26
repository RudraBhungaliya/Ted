import { authMiddleware } from "../../middleware/auth.js";
import { assertSessionOwner } from "../session/ownership.js";
import { getTranscript } from "./service.js";
export async function transcriptRoute(app) {
    app.get("/:sessionId", {
        preHandler: authMiddleware,
    }, async (req) => {
        const { sessionId } = req.params;
        await assertSessionOwner(sessionId, req.user.userId);
        const transcript = await getTranscript(sessionId);
        return {
            success: true,
            data: transcript,
        };
    });
}
