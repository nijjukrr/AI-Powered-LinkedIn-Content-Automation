export type PublishingMode = "AUTO_PUBLISH" | "REQUIRE_APPROVAL";

export type ResearchMode = "AUTO" | "MANUAL" | "COMBINED";
export type ResearchStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "FAILED";

export interface User {
  id: string;
  email: string;
  displayName?: string | null;
  createdAt?: string;
}

export interface AuthResponse {
  user: User;
}

export interface PublishingSchedule {
  id: string;
  userId: string;
  name: string;
  enabled: boolean;
  timezone: string;
  cronExpression: string;
  publishingMode: PublishingMode;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleCreateInput {
  name: string;
  timezone?: string;
  cronExpression: string;
  enabled?: boolean;
  publishingMode?: PublishingMode;
}

export interface ScheduleUpdateInput {
  name?: string;
  timezone?: string;
  cronExpression?: string;
  enabled?: boolean;
  publishingMode?: PublishingMode;
}

export type ResearchRetrievalStatus = "FETCHED" | "FAILED" | "FILTERED_SSRF";

export interface ResearchSource {
  id: string;
  sessionId: string;
  url: string;
  finalUrl?: string | null;
  title: string | null;
  siteName: string | null;
  snippet: string | null;
  extractedContent: string | null;
  summary: string | null;
  retrievalStatus: ResearchRetrievalStatus | string;
  errorMessage?: string | null;
  retrievedAt: string;
}

export interface ResearchSession {
  id: string;
  userId: string;
  topic: string;
  mode: ResearchMode;
  purpose?: string | null;
  status: ResearchStatus;
  summary: string | null;
  findings?: Record<string, unknown> | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
  sources?: ResearchSource[];
  _count?: {
    sources: number;
  };
}

export interface ResearchCreateInput {
  topic?: string;
  mode: ResearchMode;
  urls?: string[];
  purpose?: string;
  maxResults?: number;
}

export class ApiError extends Error {
  public status: number;
  public details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}
