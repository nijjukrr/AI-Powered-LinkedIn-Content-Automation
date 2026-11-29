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

export type ExecutionMode = "PLATFORM_FREE" | "BYOK";
export type EntitlementStatus = "AVAILABLE" | "RESERVED" | "CONSUMED";
export type AiProvider = "OPENAI" | "GEMINI";
export type GenerationJobStatus =
  | "PENDING"
  | "DISPATCHED"
  | "GENERATING_TEXT"
  | "GENERATING_IMAGES"
  | "COMPLETED"
  | "PARTIAL_FAILED"
  | "FAILED";

export interface FreeGenerationEntitlement {
  id: string;
  userId: string;
  status: EntitlementStatus;
  reservedJobId?: string | null;
  reservedAt?: string | null;
  consumedAt?: string | null;
  refundedAt?: string | null;
  lastFailureReason?: string | null;
}

export interface ProviderConnection {
  id: string;
  provider: AiProvider;
  label?: string | null;
  keyPreview: string;
  keyVersion: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedImage {
  id: string;
  jobId: string;
  userId: string;
  variationIndex: number;
  storageKey: string;
  mimeType: string;
  sizeBytes?: number | null;
  width?: number | null;
  height?: number | null;
  promptUsed?: string | null;
  status: "PENDING" | "READY" | "FAILED";
  errorMessage?: string | null;
  previewUrl?: string | null;
}

export interface GeneratedPost {
  id: string;
  jobId: string;
  userId: string;
  title: string;
  body: string;
  hashtags: string[];
  imagePrompt1?: string | null;
  imagePrompt2?: string | null;
  selectedImageId?: string | null;
  isEdited: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GenerationJob {
  id: string;
  userId: string;
  researchSessionId?: string | null;
  idempotencyKey: string;
  correlationId: string;
  executionMode: ExecutionMode;
  status: GenerationJobStatus;
  topic: string;
  audience?: string | null;
  tone?: string | null;
  retryCount: number;
  maxRetries: number;
  errorMessage?: string | null;
  post?: GeneratedPost | null;
  images: GeneratedImage[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
}

export interface GenerationCreateInput {
  topic?: string;
  researchSessionId?: string;
  audience?: string;
  tone?: string;
  executionMode: ExecutionMode;
  idempotencyKey: string;
}

export interface DraftUpdateInput {
  title?: string;
  body?: string;
  hashtags?: string[];
  selectedImageId?: string | null;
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
