import { db } from "../../db/client.js";
import { ForbiddenError, NotFoundError } from "../../utils/error.js";
/** 404 when the session does not exist, 403 when it belongs to someone else. */
export async function assertSessionOwner(sessionId, userId) {
    const session = await db.session.findUnique({
        where: { id: sessionId },
        select: { userId: true },
    });
    if (!session)
        throw new NotFoundError("Session not found");
    if (session.userId !== userId)
        throw new ForbiddenError();
}
