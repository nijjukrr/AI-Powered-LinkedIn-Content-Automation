export type PublishingMode = "AUTO_PUBLISH" | "REQUIRE_APPROVAL";

export interface User {
  id: string;
  email: string;
  displayName?: string | null;
  createdAt?: string;
}

export interface AuthResponse {
  user: User;
  accessToken?: string;
  tokenType?: string;
  expiresIn?: number;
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
