import { apiClient } from "./client";

// Auth endpoints
export const authApi = {
  signup: (data: { email: string; password: string; name: string }) =>
    apiClient.post<{ success: boolean; data: { user: any; accessToken?: string; refreshToken?: string }; message?: string }>("/auth/signup", data),
  login: (data: { email: string; password: string }) =>
    apiClient.post<{ success: boolean; data: { user: any; accessToken?: string; refreshToken?: string }; message?: string }>("/auth/login", data),
  logout: () => apiClient.post<{ success: boolean }>("/auth/logout"),
  me: () => apiClient.get<{ success: boolean; data: { userId: string; email: string; fullName?: string } }>("/auth/me"),
};

export type TranscriptionCheck =
  | { ok: true; latencyMs: number }
  | { ok: false; message: string };

export const realtimeApi = {
  checkAudio: () =>
    apiClient.post<{ success: boolean; transcription: TranscriptionCheck }>(
      "/audio/check",
    ),
};

export const billingApi = {
  getPlans: () => apiClient.get<any>("/billing/plans"),

  getSubscription: () => apiClient.get<any>("/billing/subscription"),

  getUsage: () => apiClient.get<any>("/billing/usage"),

  createOrder: (planId: string) =>
    apiClient.post<any>("/billing/order", {
      planId,
    }),

  getConfig: () => apiClient.get<any>("/billing/config"),

  verifyPayment: (data: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) => apiClient.post<any>("/billing/verify", data),
};
