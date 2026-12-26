import { authMiddleware } from "../../middleware/auth.js";
import { checkDeepgramConnection } from "./deepgram.js";
export async function audioCheckRoute(app) {
    // A failed check is a normal result, so it is not an HTTP error.
    app.post("/check", { preHandler: authMiddleware }, async () => ({
        success: true,
        transcription: await checkDeepgramConnection(),
    }));
}
