import {
  ApiError,
  type AuthResponse,
  type PublishingSchedule,
  type ScheduleCreateInput,
  type ScheduleUpdateInput,
  type ResearchSession,
  type ResearchCreateInput,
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
  register: (payload: { email: string; password: string; displayName?: string }) =>
    request<AuthResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  login: (payload: { email: string; password: string }) =>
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
    request<{ success: boolean; id: string }>(`/schedules/${encodeURIComponent(id)}`, {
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
    })
};
