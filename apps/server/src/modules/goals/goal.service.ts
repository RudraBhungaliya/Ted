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
const MAX_DOCUMENTS = 10;
const MAX_DOCUMENT_LENGTH = 100_000;

export const PDF_LIMITS = {
  goal: { pages: 20, length: MAX_TEXT_LENGTH },
  document: { pages: 150, length: MAX_DOCUMENT_LENGTH },
};

// PostgreSQL text cannot hold NUL characters, which some PDFs contain.
const cleanText = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .transform((text) => text.replaceAll("\0", "").trim());
const longText = cleanText(MAX_TEXT_LENGTH);

export const goalSchema = z.object({
  title: z.string().trim().min(1, "Enter a title").max(120),
  resume: longText.default(""),
  jobDescription: longText.default(""),
  stories: longText.default(""),
});

export const documentSchema = z.object({
  title: z.string().trim().min(1, "Enter a title").max(120),
  text: cleanText(MAX_DOCUMENT_LENGTH).refine(Boolean, "The document is empty"),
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

const DOCUMENT_INFO = {
  id: true,
  title: true,
  length: true,
  createdAt: true,
} as const;

export async function listDocuments(goalId: string, userId: string) {
  await getOwnedGoal(goalId, userId);
  return db.knowledgeDocument.findMany({
    where: { goalId },
    select: DOCUMENT_INFO,
    orderBy: { createdAt: "asc" },
  });
}

export async function addDocument(
  goalId: string,
  userId: string,
  { title, text }: z.infer<typeof documentSchema>,
) {
  await getOwnedGoal(goalId, userId);
  return db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (
      (await tx.knowledgeDocument.count({ where: { goalId } })) >= MAX_DOCUMENTS
    ) {
      throw new BadRequestError(
        `A goal can hold up to ${MAX_DOCUMENTS} documents. Remove one first.`,
      );
    }
    return tx.knowledgeDocument.create({
      data: { goalId, title, text, length: text.length },
      select: DOCUMENT_INFO,
    });
  });
}

export async function deleteDocument(
  goalId: string,
  documentId: string,
  userId: string,
) {
  await getOwnedGoal(goalId, userId);
  const { count } = await db.knowledgeDocument.deleteMany({
    where: { id: documentId, goalId },
  });
  if (count === 0) throw new NotFoundError("Document not found");
}

/** Reads the text of a PDF. The file itself is not stored. */
export async function extractPdfText(
  file: Buffer,
  limits: { pages: number; length: number },
): Promise<string> {
  if (!file.subarray(0, 1024).includes("%PDF-")) {
    throw new BadRequestError("This file is not a PDF.");
  }

  let text: string;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(file));
    try {
      if (pdf.numPages > limits.pages) {
        throw new BadRequestError(
          `The PDF has ${pdf.numPages} pages. The limit is ${limits.pages}.`,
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
  if (text.length > limits.length) {
    throw new BadRequestError(
      `This PDF has ${text.length.toLocaleString("en-US")} characters of text. The limit is ${limits.length.toLocaleString("en-US")}. Split it, or paste the parts you need.`,
    );
  }
  return text;
}
