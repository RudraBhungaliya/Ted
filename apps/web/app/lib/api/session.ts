import { getApiOrigin, getAuthHeaders } from "./client";

const API_BASE = `${getApiOrigin()}/api/session/`;

export async function getAllSessions() {
  const response = await fetch(`${API_BASE}user/all`, {
    credentials: "include",
    headers: getAuthHeaders(),
  });

  if (!response.ok) {
    throw new Error("Failed to fetch sessions.");
  }

  return response.json();
}

export async function getSession(sessionId: string) {
  const response = await fetch(`${API_BASE}${sessionId}`, {
    credentials: "include",
    headers: getAuthHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch session with id ${sessionId}`);
  }

  const data = await response.json();
  return data.session ?? data;
}

export async function deleteSession(sessionId: string) {
  const response = await fetch(`${API_BASE}${sessionId}`, {
    method: "DELETE",
    credentials: "include",
    headers: getAuthHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Failed to delete session ${sessionId}`);
  }

  return response.json();
}

export async function regenerateSessionSummary(sessionId: string) {
  const response = await fetch(`${API_BASE}${sessionId}/summary`, {
    method: "POST",
    credentials: "include",
    headers: getAuthHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Failed to regenerate summary for session ${sessionId}`);
  }

  const data = await response.json();
  return data.session ?? data;
}
