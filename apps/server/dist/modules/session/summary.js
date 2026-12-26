import { z } from "zod";
import { db } from "../../db/client.js";
import { generateAiJson } from "../ai/json.js";
import { countFillers } from "../realtime/coaching.js";
// Models sometimes answer "85/100", 85.5 or "high"; the database needs an int.
const scoreSchema = z.preprocess((value) => {
    const score = typeof value === "string" ? parseFloat(value) : value;
    return typeof score === "number" && Number.isFinite(score)
        ? Math.round(Math.max(0, Math.min(100, score)))
        : undefined;
}, z.number().optional());
const summarySchema = z.object({
    title: z.string().trim().optional().catch(undefined),
    overview: z.string().trim().min(1),
    keyPoints: z.array(z.string()).catch([]),
    actionItems: z.array(z.string()).catch([]),
    overallScore: scoreSchema,
    communicationScore: scoreSchema,
    technicalScore: scoreSchema,
});
export async function generateSessionSummary(sessionId) {
    let totalWords = 0;
    let fillerCount = 0;
    let confidenceScore = 0;
    try {
        // 1. Fetch transcripts and AI messages
        const session = await db.session.findUnique({
            where: { id: sessionId },
            include: {
                transcripts: {
                    orderBy: {
                        createdAt: "asc",
                    },
                },
                aiMessages: {
                    orderBy: {
                        createdAt: "asc",
                    },
                },
            },
        });
        if (!session) {
            console.warn(`Session ${sessionId} not found for summary generation.`);
            return;
        }
        if (session.transcripts.length === 0 && session.aiMessages.length === 0) {
            console.log(`No transcripts recorded for session ${sessionId}. Storing default empty summary and analytics.`);
            await db.sessionSummary.upsert({
                where: {
                    sessionId,
                },
                create: {
                    sessionId,
                    overview: "No conversation recorded.",
                    keyPoints: [],
                    actionItems: [],
                },
                update: {
                    overview: "No conversation recorded.",
                    keyPoints: [],
                    actionItems: [],
                },
            });
            await db.sessionAnalytics.upsert({
                where: {
                    sessionId,
                },
                create: {
                    sessionId,
                    totalWords: 0,
                    fillerCount: 0,
                    confidenceScore: 0,
                    communicationScore: 0,
                    technicalScore: 0,
                },
                update: {
                    totalWords: 0,
                    fillerCount: 0,
                    confidenceScore: 0,
                    communicationScore: 0,
                    technicalScore: 0,
                },
            });
            return;
        }
        // 2. Calculate local metrics from USER transcripts FIRST
        const userTranscripts = session.transcripts.filter((t) => t.speakerType === "USER");
        const concatenatedUserText = userTranscripts.map((t) => t.text).join(" ");
        const words = concatenatedUserText.split(/\s+/).filter(Boolean);
        totalWords = words.length;
        // Saved transcripts no longer contain "um" and "uh", so prefer the live
        // count. Sessions without one only have the text.
        const measured = await db.sessionAnalytics.findUnique({
            where: { sessionId },
        });
        fillerCount =
            measured?.speakingSeconds != null
                ? measured.fillerCount
                : countFillers(concatenatedUserText);
        // 4 points per filler in 100 words, so long sessions are not punished.
        const fillerPenalty = (fillerCount * 400) / Math.max(100, totalWords);
        confidenceScore = Math.max(0, Math.min(100, Math.round(100 - fillerPenalty - (totalWords < 20 ? 20 : 0))));
        // 3. Format transcript
        const transcriptHistory = session.transcripts.map((t) => ({
            speakerName: t.speakerName,
            text: t.text,
            timestamp: t.createdAt.getTime(),
            speakerType: t.speakerType,
        }));
        const aiMessageHistory = session.aiMessages.map((m) => ({
            speakerName: "TED (AI)",
            text: m.text,
            timestamp: m.createdAt.getTime(),
            speakerType: "AI",
        }));
        const legacyAiTranscriptHistory = transcriptHistory
            .filter((t) => t.speakerType === "AI")
            .filter((t) => {
            return !session.aiMessages.some((m) => {
                return (m.text.trim() === t.text.trim() &&
                    Math.abs(m.createdAt.getTime() - t.timestamp) < 5000);
            });
        });
        const nonAiTranscriptHistory = transcriptHistory.filter((t) => t.speakerType !== "AI");
        const historyText = [
            ...nonAiTranscriptHistory,
            ...aiMessageHistory,
            ...legacyAiTranscriptHistory,
        ]
            .sort((a, b) => a.timestamp - b.timestamp)
            .map((t) => `${t.speakerName}: ${t.text}`)
            .join("\n");
        const isMeeting = session.mode === "MEETING";
        const prompt = isMeeting
            ? `
You are an expert executive assistant and meeting coordinator. You will analyze the conversation transcripts and the AI assistant responses from a casual meeting/discussion session.

Analyze the meeting's progression, clarity of discussion, and key terms clarified to generate a meeting evaluation summary.

Meeting Transcript & Assistant Response History:
${historyText}

Evaluate:
1. Overall meeting score (0 to 100 based on coordination, clarity, task alignment, and communication).
2. Key strengths / positive takeaways (3-5 items, e.g. clear explanations, good queries, productive flow).
3. Areas of weakness or missed items (3-5 items, e.g. undefined acronyms, circular discussions, unresolved questions).
4. Detailed recommendations:
   - Key topics and terms defined/clarified during the session.
   - Specific action items and follow-ups.
   - Suggested next steps for better alignment.

Provide the response in the following JSON format:
{
  "title": "string (a short, descriptive 3-5 word title for the meeting)",
  "overview": "string",
  "keyPoints": ["string"],
  "actionItems": ["string"],
  "overallScore": number,
  "communicationScore": number,
  "technicalScore": number
}

Return ONLY valid JSON.
`
            : `
You are an expert technical interview coach. You will analyze the conversation transcripts and the AI copilot responses from a mock interview session.

Analyze the user's performance and answer quality to generate an evaluation summary.

Mock Interview Transcript & Feedback History:
${historyText}

Evaluate:
1. Overall interview score (0 to 100 based on standard tech interview rubrics, communication, and correctness).
2. Key strengths (3-5 items, keep them concise and specific).
3. Areas of weakness or improvement (3-5 items).
4. Detailed recommendations:
   - STAR compliance analysis (Situation, Task, Action, Result check on their responses).
   - Specific recommended answers or structuring for their weak areas.
   - Core action items they should execute next.

Provide the response in the following JSON format:
{
  "title": "string (a short, descriptive 3-5 word title for the interview topic)",
  "overview": "string",
  "keyPoints": ["string"],
  "actionItems": ["string"],
  "overallScore": number,
  "communicationScore": number,
  "technicalScore": number
}

Return ONLY valid JSON.
`;
        // 4. Request JSON from Gemini (with automatic xAI Grok fallback)
        const json = await generateAiJson({
            label: "Summary",
            prompt,
            schema: summarySchema,
        });
        if (!json) {
            throw new Error("No AI provider returned a usable summary.");
        }
        if (json.title) {
            await db.session.update({
                where: { id: sessionId },
                data: { title: json.title },
            });
        }
        // 5. Save to PostgreSQL db for summary
        await db.sessionSummary.upsert({
            where: {
                sessionId,
            },
            create: {
                sessionId,
                overview: json.overview,
                keyPoints: json.keyPoints,
                actionItems: json.actionItems,
            },
            update: {
                overview: json.overview,
                keyPoints: json.keyPoints,
                actionItems: json.actionItems,
            },
        });
        const finalTechnicalScore = json.technicalScore ?? json.overallScore ?? 80;
        const finalCommunicationScore = json.communicationScore ?? json.overallScore ?? 80;
        // 6. Save to PostgreSQL db for analytics
        await db.sessionAnalytics.upsert({
            where: {
                sessionId,
            },
            create: {
                sessionId,
                totalWords,
                fillerCount,
                confidenceScore,
                communicationScore: finalCommunicationScore,
                technicalScore: finalTechnicalScore,
            },
            update: {
                totalWords,
                fillerCount,
                confidenceScore,
                communicationScore: finalCommunicationScore,
                technicalScore: finalTechnicalScore,
            },
        });
        console.log(`Generated summary and analytics for session: ${sessionId}`);
    }
    catch (error) {
        console.error("Failed to generate session summary and analytics:", error);
        // Fallback summary and analytics on failure so we don't crash
        try {
            const existing = await db.session.findUnique({
                where: { id: sessionId },
                include: { summary: true },
            });
            // Session deleted meanwhile, or a failed regeneration: keep what is there.
            if (!existing || existing.summary)
                return;
            const fallbackTitle = existing.mode === "MEETING" ? "Quick Meeting Session" : "Quick Interview Session";
            await db.session.update({
                where: { id: sessionId },
                data: { title: fallbackTitle },
            });
            await db.sessionSummary.upsert({
                where: {
                    sessionId,
                },
                create: {
                    sessionId,
                    overview: `Mock session completed. Total words spoken: ${totalWords}. Filler words count: ${fillerCount}. Confidence rating estimated at ${confidenceScore}%.`,
                    keyPoints: ["Detailed speech pacing assessment", `${totalWords} words captured`],
                    actionItems: ["Practice reducing filler word frequency", "Aim to increase length of answers to exceed 20 words for structural completeness"],
                },
                update: {
                    overview: `Mock session completed. Total words spoken: ${totalWords}. Filler words count: ${fillerCount}. Confidence rating estimated at ${confidenceScore}%.`,
                    keyPoints: ["Detailed speech pacing assessment", `${totalWords} words captured`],
                    actionItems: ["Practice reducing filler word frequency", "Aim to increase length of answers to exceed 20 words for structural completeness"],
                },
            });
        }
        catch { }
        try {
            await db.sessionAnalytics.upsert({
                where: {
                    sessionId,
                },
                create: {
                    sessionId,
                    totalWords,
                    fillerCount,
                    confidenceScore,
                    communicationScore: 75,
                    technicalScore: 75,
                },
                update: {
                    totalWords,
                    fillerCount,
                    confidenceScore,
                    communicationScore: 75,
                    technicalScore: 75,
                },
            });
        }
        catch { }
    }
}
