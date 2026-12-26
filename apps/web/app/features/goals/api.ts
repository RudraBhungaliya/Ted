import { apiClient } from "../../lib/api/client";

export type GoalInput = {
  title: string;
  resume: string;
  jobDescription: string;
  stories: string;
};

export type Goal = GoalInput & { id: string; updatedAt: string };

export type GoalDocument = {
  id: string;
  title: string;
  /** In characters */
  length: number;
};

type ApiResponse<T> = { success: boolean; data: T };

export const goalsApi = {
  list: () => apiClient.get<ApiResponse<Goal[]>>("/goals"),
  create: (input: GoalInput) =>
    apiClient.post<ApiResponse<Goal>>("/goals", input),
  update: (id: string, input: GoalInput) =>
    apiClient.put<ApiResponse<Goal>>(`/goals/${id}`, input),
  remove: (id: string) =>
    apiClient.delete<{ success: boolean }>(`/goals/${id}`),
  listDocuments: (goalId: string) =>
    apiClient.get<ApiResponse<GoalDocument[]>>(`/goals/${goalId}/documents`),
  addDocument: (goalId: string, input: { title: string; text: string }) =>
    apiClient.post<ApiResponse<GoalDocument>>(
      `/goals/${goalId}/documents`,
      input,
    ),
  removeDocument: (goalId: string, documentId: string) =>
    apiClient.delete<{ success: boolean }>(
      `/goals/${goalId}/documents/${documentId}`,
    ),
  /** Documents may be longer than the texts of a goal. */
  extractPdf: (file: File, kind: "goal" | "document" = "goal") =>
    apiClient.request<ApiResponse<{ text: string }>>(
      `/goals/extract-pdf?for=${kind}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: file,
      },
    ),
};

// Shared by all windows, so a goal picked in the main window also applies to
// sessions started from the desktop overlay.
const SELECTED_GOAL_KEY = "tedSelectedGoalId";

export function getSelectedGoalId(): string | null {
  return localStorage.getItem(SELECTED_GOAL_KEY);
}

export function setSelectedGoalId(goalId: string | null) {
  if (goalId) localStorage.setItem(SELECTED_GOAL_KEY, goalId);
  else localStorage.removeItem(SELECTED_GOAL_KEY);
}
