import { z } from "zod";
import { extractText, getDocumentProxy } from "unpdf";
import { db } from "../../db/client.js";
import { lockUser } from "../../db/locks.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/error.js";

const MAX_GOALS = 20;
const MAX_TEXT_LENGTH = 30_000;
const MAX_PDF_PAGES = 20;

// PostgreSQL text cannot hold NUL characters, which some PDFs contain.
const longText = z
  .string()
  .max(MAX_TEXT_LENGTH)
  .transform((text) => text.replaceAll("\0", "").trim());

export const goalSchema = z.object({
  title: z.string().trim().min(1, "Enter a title").max(120),
  resume: longText.default(""),
  jobDescription: longText.default(""),
  stories: longText.default(""),
});

export type GoalInput = z.infer<typeof goalSchema>;

/** 404 when the goal does not exist, 403 when it belongs to someone else. */
export async function getOwnedGoal(goalId: string, userId: string) {
  const goal = await db.goal.findUnique({ where: { id: goalId } });
  if (!goal) throw new NotFoundError("Goal not found");
  if (goal.userId !== userId) throw new ForbiddenError();
  return goal;
}

export function listGoals(userId: string) {
  return db.goal.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
  });
}

export function createGoal(userId: string, input: GoalInput) {
  return db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if ((await tx.goal.count({ where: { userId } })) >= MAX_GOALS) {
      throw new BadRequestError(
        `You can keep up to ${MAX_GOALS} goals. Delete one first.`,
      );
    }
    return tx.goal.create({ data: { ...input, userId } });
  });
}

export async function updateGoal(
  goalId: string,
  userId: string,
  input: GoalInput,
) {
  await getOwnedGoal(goalId, userId);
  return db.goal.update({ where: { id: goalId }, data: input });
}

export async function deleteGoal(goalId: string, userId: string) {
  await getOwnedGoal(goalId, userId);
  await db.goal.delete({ where: { id: goalId } });
}

/** Reads the text of a PDF. The file itself is not stored. */
export async function extractPdfText(file: Buffer): Promise<string> {
  if (!file.subarray(0, 1024).includes("%PDF-")) {
    throw new BadRequestError("This file is not a PDF.");
  }

  let text: string;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(file));
    try {
      if (pdf.numPages > MAX_PDF_PAGES) {
        throw new BadRequestError(
          `The PDF has ${pdf.numPages} pages. The limit is ${MAX_PDF_PAGES}.`,
        );
      }
      const pages = (await extractText(pdf, { mergePages: false })).text;
      text = pages.join("\n\n").replaceAll("\0", "").trim();
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    throw new BadRequestError(
      "This PDF could not be read. It may be damaged or password-protected.",
    );
  }

  if (!text) {
    throw new BadRequestError(
      "This PDF contains no text, only images. Paste the text instead.",
    );
  }
  return text.slice(0, MAX_TEXT_LENGTH);
}
