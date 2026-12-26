import { apiClient } from "../../lib/api/client";

export type GoalInput = {
  title: string;
  resume: string;
  jobDescription: string;
  stories: string;
};

export type Goal = GoalInput & { id: string; updatedAt: string };

type ApiResponse<T> = { success: boolean; data: T };

export const goalsApi = {
  list: () => apiClient.get<ApiResponse<Goal[]>>("/goals"),
  create: (input: GoalInput) =>
    apiClient.post<ApiResponse<Goal>>("/goals", input),
  update: (id: string, input: GoalInput) =>
    apiClient.put<ApiResponse<Goal>>(`/goals/${id}`, input),
  remove: (id: string) =>
    apiClient.delete<{ success: boolean }>(`/goals/${id}`),
  extractPdf: (file: File) =>
    apiClient.request<ApiResponse<{ text: string }>>("/goals/extract-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: file,
    }),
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
