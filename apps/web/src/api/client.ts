import {
  ApiError,
  type AuthResponse,
  type PublishingSchedule,
  type ScheduleCreateInput,
  type ScheduleUpdateInput,
  type ResearchSession,
  type ResearchCreateInput,
  type FreeGenerationEntitlement,
  type ProviderConnection,
  type AiProvider,
  type GenerationJob,
  type GenerationCreateInput,
  type DraftUpdateInput,
  type GeneratedPost,
  type LinkedInConnectionInfo,
  type LinkedInPublishRecord,
  type LinkedInPublishInput,
  type User
} from "../types/api";

const BASE_URL = import.meta.env?.VITE_API_BASE_URL ?? "/api";

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers = new Headers(options.headers);

  if (!headers.has("Content-Type") && options.body && typeof options.body === "string") {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: "include" // Include cookies for HttpOnly authentication
  });

  const contentType = response.headers.get("content-type");
  const isJson = contentType && contentType.includes("application/json");
  const data = isJson ? await response.json() : null;

  if (!response.ok) {
    const message = data?.error ?? data?.message ?? `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status, data?.details);
  }

  return data as T;
}

export const api = {
  // Health
  getHealth: () => request<{ status: string; service: string }>("/health"),

  // Auth
  register: (payload: { email: string; password: string; displayName?: string; ownerApprovalPassword?: string }) =>
    request<AuthResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  login: (payload: { email: string; password: string; ownerApprovalPassword?: string }) =>
    request<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  getMe: () => request<{ user: User }>("/auth/me"),

  logout: () =>
    request<{ message: string }>("/auth/logout", {
      method: "POST"
    }),

  // Schedules
  getSchedules: () => request<{ schedules: PublishingSchedule[] }>("/schedules"),

  createSchedule: (payload: ScheduleCreateInput) =>
    request<{ schedule: PublishingSchedule }>("/schedules", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  updateSchedule: (id: string, payload: ScheduleUpdateInput) =>
    request<{ schedule: PublishingSchedule }>(`/schedules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),

  deleteSchedule: (id: string) =>
    request<null>(`/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  triggerSchedule: (id: string) =>
    request<{ message: string; scheduleId: string; executionId?: string }>(`/schedules/${encodeURIComponent(id)}/trigger`, {
      method: "POST"
    }),

  // Research
  getResearchSessions: () => request<{ sessions: ResearchSession[] }>("/research"),

  getResearchSession: (id: string) =>
    request<{ session: ResearchSession }>(`/research/${encodeURIComponent(id)}`),

  startResearch: (payload: ResearchCreateInput) =>
    request<{ session: ResearchSession }>("/research", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  deleteResearchSession: (id: string) =>
    request<{ success: boolean; id: string }>(`/research/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  // M3 AI Generation, Entitlement & BYOK Providers
  getEntitlement: () => request<{ entitlement: FreeGenerationEntitlement }>("/entitlement"),

  getProviders: () => request<{ providers: ProviderConnection[] }>("/providers"),

  upsertProvider: (provider: AiProvider, payload: { apiKey: string; label?: string }) =>
    request<{ provider: ProviderConnection }>(`/providers/${encodeURIComponent(provider)}`, {
      method: "PUT",
      body: JSON.stringify(payload)
    }),

  deleteProvider: (provider: AiProvider) =>
    request<null>(`/providers/${encodeURIComponent(provider)}`, {
      method: "DELETE"
    }),

  createGeneration: (payload: GenerationCreateInput) =>
    request<{ job: GenerationJob; deduplicated: boolean }>("/generations", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  getGenerations: () => request<{ jobs: GenerationJob[] }>("/generations"),

  getGeneration: (id: string) =>
    request<{ job: GenerationJob }>(`/generations/${encodeURIComponent(id)}`),

  retryGeneration: (id: string) =>
    request<{ job: GenerationJob }>(`/generations/${encodeURIComponent(id)}/retry`, {
      method: "POST"
    }),

  refundGeneration: (id: string) =>
    request<{ refunded: boolean; jobId: string }>(`/generations/${encodeURIComponent(id)}/refund`, {
      method: "POST"
    }),

  updateDraft: (jobId: string, payload: DraftUpdateInput) =>
    request<{ post: GeneratedPost }>(`/generations/${encodeURIComponent(jobId)}/draft`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),

  // M4 LinkedIn OAuth 2.0 & Official Posts API Publishing
  getLinkedInAuthUrl: (redirectAfter = "/") =>
    request<{ authUrl: string }>(`/auth/linkedin?mode=json&redirectAfter=${encodeURIComponent(redirectAfter)}`),

  getLinkedInStatus: () =>
    request<{ connection: LinkedInConnectionInfo }>("/auth/linkedin/status"),

  disconnectLinkedIn: () =>
    request<{ connection: LinkedInConnectionInfo }>("/auth/linkedin", {
      method: "DELETE"
    }),

  publishToLinkedIn: (payload: LinkedInPublishInput) =>
    request<{ record: LinkedInPublishRecord; deduplicated: boolean }>("/linkedin/publish", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  getLinkedInPosts: () =>
    request<{ posts: LinkedInPublishRecord[] }>("/linkedin/posts")
};
