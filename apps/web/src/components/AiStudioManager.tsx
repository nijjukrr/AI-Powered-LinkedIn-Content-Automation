import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Sparkles,
  KeyRound,
  Image as ImageIcon,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Save,
  Trash2,
  RotateCcw,
  ShieldCheck,
  FileText,
  Layers,
  Clock,
  Send,
  ExternalLink,
  Unlink
} from "lucide-react";
import { api } from "../api/client";
import {
  ApiError,
  type AiProvider,
  type ExecutionMode,
  type FreeGenerationEntitlement,
  type GenerationJob,
  type LinkedInConnectionInfo,
  type LinkedInPublishRecord,
  type ProviderConnection,
  type ResearchSession
} from "../types/api";

export interface AiStudioManagerProps {
  initialJobs?: GenerationJob[];
  initialActiveJob?: GenerationJob | null;
  initialEntitlement?: FreeGenerationEntitlement | null;
  initialProviders?: ProviderConnection[];
  initialResearchSessions?: ResearchSession[];
  initialLinkedInConnection?: LinkedInConnectionInfo | null;
  initialPublishHistory?: LinkedInPublishRecord[];
}

export const AiStudioManager: React.FC<AiStudioManagerProps> = ({
  initialJobs = [],
  initialActiveJob = null,
  initialEntitlement = null,
  initialProviders = [],
  initialResearchSessions = [],
  initialLinkedInConnection = null,
  initialPublishHistory = []
}) => {
  const [entitlement, setEntitlement] = useState<FreeGenerationEntitlement | null>(initialEntitlement);
  const [providers, setProviders] = useState<ProviderConnection[]>(initialProviders);
  const [researchSessions, setResearchSessions] = useState<ResearchSession[]>(initialResearchSessions);
  const [jobs, setJobs] = useState<GenerationJob[]>(initialJobs);
  const [activeJob, setActiveJob] = useState<GenerationJob | null>(initialActiveJob);

  // Generation Form
  const [topic, setTopic] = useState("");
  const [researchSessionId, setResearchSessionId] = useState("");
  const [audience, setAudience] = useState("Software engineers and AI builders");
  const [tone, setTone] = useState("conversational, practical, and insightful");
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("PLATFORM_FREE");

  // Draft Editor State
  const [draftTitle, setDraftTitle] = useState(initialActiveJob?.post?.title || "");
  const [draftBody, setDraftBody] = useState(initialActiveJob?.post?.body || "");
  const [draftHashtags, setDraftHashtags] = useState(
    (initialActiveJob?.post?.hashtags || []).join(" ")
  );
  const [selectedImageId, setSelectedImageId] = useState<string | null>(
    initialActiveJob?.post?.selectedImageId || null
  );

  // Provider Key Settings Form
  const [showProviders, setShowProviders] = useState(false);
  const [openAiKeyInput, setOpenAiKeyInput] = useState("");
  const [geminiKeyInput, setGeminiKeyInput] = useState("");
  const [savingProvider, setSavingProvider] = useState<AiProvider | null>(null);

  // UI Status
  const [generating, setGenerating] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // LinkedIn OAuth & Publishing State
  const [linkedinConnection, setLinkedinConnection] = useState<LinkedInConnectionInfo | null>(
    initialLinkedInConnection
  );
  const [linkedinConnecting, setLinkedinConnecting] = useState(false);
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [publishHistory, setPublishHistory] = useState<LinkedInPublishRecord[]>(initialPublishHistory);
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [includeImageOnPublish, setIncludeImageOnPublish] = useState(true);
  const [publishing, setPublishing] = useState(false);

  const activeJobRef = useRef<GenerationJob | null>(initialActiveJob);
  activeJobRef.current = activeJob;

  const hydrateDraftFields = useCallback((job: GenerationJob | null) => {
    if (!job?.post) {
      setDraftTitle("");
      setDraftBody("");
      setDraftHashtags("");
      setSelectedImageId(null);
      return;
    }
    setDraftTitle(job.post.title);
    setDraftBody(job.post.body);
    setDraftHashtags((job.post.hashtags || []).join(" "));
    const firstReady = job.images.find((i) => i.status === "READY")?.id ?? null;
    setSelectedImageId(job.post.selectedImageId || firstReady);
  }, []);

  const loadStudioData = useCallback(async (autoSelectLatest = false, isCancelled?: () => boolean) => {
    try {
      const [entRes, provRes, resRes, jobsRes, liConnRes, liPostsRes] = await Promise.all([
        api.getEntitlement(),
        api.getProviders(),
        api.getResearchSessions(),
        api.getGenerations(),
        api.getLinkedInStatus().catch(() => ({ connection: null })),
        api.getLinkedInPosts().catch(() => ({ posts: [] }))
      ]);
      if (isCancelled?.()) return;

      setEntitlement(entRes.entitlement);
      setProviders(provRes.providers);
      setResearchSessions(resRes.sessions.filter((s) => s.status === "COMPLETED"));
      setJobs(jobsRes.jobs);
      if (liConnRes.connection) setLinkedinConnection(liConnRes.connection);
      setPublishHistory(liPostsRes.posts);

      if (autoSelectLatest && jobsRes.jobs.length > 0 && !activeJobRef.current) {
        setActiveJob(jobsRes.jobs[0]);
        hydrateDraftFields(jobsRes.jobs[0]);
      }

      if (entRes.entitlement.status === "CONSUMED" && provRes.providers.length >= 2) {
        setExecutionMode("BYOK");
      }
    } catch {
      // Handled gracefully
    }
  }, [hydrateDraftFields]);

  useEffect(() => {
    let cancelled = false;
    loadStudioData(true, () => cancelled);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const liStatus = params.get("linkedin");
      const liErr = params.get("linkedin_error");
      if (liStatus === "connected") {
        setSuccess("LinkedIn account connected successfully.");
      } else if (liErr) {
        setError(liErr);
      }
    }
    return () => {
      cancelled = true;
    };
  }, [loadStudioData]);

  // Poll in-flight PLATFORM_FREE / async jobs
  useEffect(() => {
    if (
      !activeJob ||
      !["PENDING", "DISPATCHED", "GENERATING_TEXT", "GENERATING_IMAGES"].includes(activeJob.status)
    ) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await api.getGeneration(activeJob.id);
        setActiveJob(res.job);
        if (["COMPLETED", "PARTIAL_FAILED", "FAILED"].includes(res.job.status)) {
          hydrateDraftFields(res.job);
          loadStudioData(false);
        }
      } catch {
        // Retry next tick
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [activeJob, hydrateDraftFields, loadStudioData]);

  const handleSaveProvider = async (provider: AiProvider) => {
    setError(null);
    setSuccess(null);
    const keyVal = provider === "OPENAI" ? openAiKeyInput.trim() : geminiKeyInput.trim();
    if (keyVal.length < 12) {
      setError(`Enter a valid ${provider} API key (at least 12 characters).`);
      return;
    }

    setSavingProvider(provider);
    try {
      await api.upsertProvider(provider, { apiKey: keyVal });
      if (provider === "OPENAI") setOpenAiKeyInput("");
      else setGeminiKeyInput("");
      setSuccess(`${provider} API key encrypted and saved securely.`);
      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : `Failed to save ${provider} credentials.`);
    } finally {
      setSavingProvider(null);
    }
  };

  const handleDeleteProvider = async (provider: AiProvider) => {
    setError(null);
    setSuccess(null);
    try {
      await api.deleteProvider(provider);
      setSuccess(`${provider} credentials removed.`);
      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : `Failed to remove ${provider} credentials.`);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!topic.trim() && !researchSessionId) {
      setError("Enter a topic or select a completed M2 research session.");
      return;
    }

    if (executionMode === "BYOK") {
      const hasOpenAi = providers.some((p) => p.provider === "OPENAI" && p.isActive);
      const hasGemini = providers.some((p) => p.provider === "GEMINI" && p.isActive);
      if (!hasOpenAi || !hasGemini) {
        const missing = [!hasOpenAi && "OpenAI", !hasGemini && "Gemini"].filter(Boolean).join(" & ");
        setError(`Missing BYOK credentials for ${missing}. Open Provider Settings to configure your keys.`);
        setShowProviders(true);
        return;
      }
    }

    setGenerating(true);
    try {
      const idempotencyKey = `gen_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const res = await api.createGeneration({
        topic: topic.trim() || undefined,
        researchSessionId: researchSessionId || undefined,
        audience: audience.trim() || undefined,
        tone: tone.trim() || undefined,
        executionMode,
        idempotencyKey
      });

      setActiveJob(res.job);
      hydrateDraftFields(res.job);

      if (res.job.status === "COMPLETED") {
        setSuccess("Generated 1 LinkedIn post and 1 editorial image.");
      } else if (res.job.status === "PARTIAL_FAILED") {
        setError(res.job.errorMessage || "Post generated, but the image failed. You can retry.");
      } else if (res.job.status === "FAILED") {
        setError(res.job.errorMessage || "Generation failed.");
      } else {
        setSuccess("Generation job dispatched. Waiting for results...");
      }

      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Failed to start AI generation.");
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeJob?.post) return;
    setError(null);
    setSuccess(null);
    setSavingDraft(true);
    try {
      const tags = draftHashtags
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.updateDraft(activeJob.id, {
        title: draftTitle.trim(),
        body: draftBody.trim(),
        hashtags: tags,
        selectedImageId
      });
      setActiveJob((prev) => (prev ? { ...prev, post: res.post } : prev));
      setSuccess("Draft changes saved to PostgreSQL.");
      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Failed to save draft.");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setError(null);
    setSuccess(null);
    setRetrying(true);
    try {
      const res = await api.retryGeneration(jobId);
      setActiveJob(res.job);
      hydrateDraftFields(res.job);
      setSuccess(
        res.job.status === "COMPLETED"
          ? "Retry succeeded! All outputs are ready."
          : `Retry finished with status: ${res.job.status}`
      );
      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Failed to retry generation job.");
    } finally {
      setRetrying(false);
    }
  };

  const handleRefundJob = async (jobId: string) => {
    setError(null);
    setSuccess(null);
    try {
      await api.refundGeneration(jobId);
      setSuccess("Job abandoned and free entitlement refunded.");
      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Failed to refund job.");
    }
  };

  const handleConnectLinkedIn = async () => {
    setError(null);
    setSuccess(null);
    setLinkedinConnecting(true);
    try {
      const { authUrl } = await api.getLinkedInAuthUrl("/");
      if (typeof window !== "undefined") {
        window.location.assign(authUrl);
      }
    } catch (err: unknown) {
      setLinkedinConnecting(false);
      setError(err instanceof ApiError ? err.message : "Failed to start LinkedIn OAuth connection.");
    }
  };

  const handleDisconnectLinkedIn = async () => {
    setError(null);
    setSuccess(null);
    setDisconnecting(true);
    try {
      const res = await api.disconnectLinkedIn();
      setLinkedinConnection(res.connection);
      setShowDisconnectConfirm(false);
      setSuccess("LinkedIn account disconnected and tokens cleared.");
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Failed to disconnect LinkedIn account.");
    } finally {
      setDisconnecting(false);
    }
  };

  const handlePublishToLinkedIn = async () => {
    if (!activeJob?.post) return;
    setError(null);
    setSuccess(null);
    setPublishing(true);
    try {
      const tagsArray = draftHashtags
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const idempotencyKey = `li_pub_${activeJob.id}_${Date.now()}`;
      const res = await api.publishToLinkedIn({
        generationJobId: activeJob.id,
        title: draftTitle.trim(),
        body: draftBody.trim(),
        hashtags: tagsArray,
        includeImage: Boolean(includeImageOnPublish && selectedPreviewImg),
        idempotencyKey,
        confirmed: true
      });
      setShowPublishConfirm(false);
      setSuccess(
        res.record.linkedinPostUrn
          ? `Published to LinkedIn (${res.record.linkedinPostUrn}).`
          : "Published to LinkedIn."
      );
      await loadStudioData(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Failed to publish post to LinkedIn.");
    } finally {
      setPublishing(false);
    }
  };

  const openAiConn = providers.find((p) => p.provider === "OPENAI");
  const geminiConn = providers.find((p) => p.provider === "GEMINI");
  const selectedPreviewImg = activeJob?.images.find((i) => i.id === selectedImageId && i.status === "READY");

  return (
    <div className="studio-container">
      {error && (
        <div className="status-notice error">
          <AlertCircle size={15} />
          <span>{error}</span>
          <button type="button" className="link-btn" style={{ marginLeft: "auto" }} onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {success && (
        <div className="status-notice success">
          <CheckCircle2 size={15} />
          <span>{success}</span>
          <button type="button" className="link-btn" style={{ marginLeft: "auto" }} onClick={() => setSuccess(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* LinkedIn Account Connection Card */}
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-heading" style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <svg width="24" height="24" viewBox="0 0 24 24" aria-label="LinkedIn logo" role="img">
              <rect width="24" height="24" rx="4" fill="#0A66C2" />
              <path
                fill="#FFFFFF"
                d="M7.5 10v7H5v-7h2.5zm-1.25-4a1.45 1.45 0 110 2.9 1.45 1.45 0 010-2.9zM19 13.1V17h-2.5v-3.5c0-.9-.32-1.5-1.13-1.5-.62 0-.98.42-1.14.82-.06.15-.08.35-.08.56V17H11.65s.03-6.4 0-7h2.5v1c.33-.51.92-1.24 2.25-1.24 1.64 0 2.6 1.08 2.6 3.34z"
              />
            </svg>
            <div>
              <div className="eyebrow">LINKEDIN INTEGRATION</div>
              <h2 style={{ margin: 0 }}>
                {linkedinConnection?.connected ? "Connected LinkedIn Account" : "Connect LinkedIn Account"}
              </h2>
            </div>
          </div>
          {linkedinConnection?.connected ? (
            <span className="meta-pill status completed">CONNECTED</span>
          ) : (
            <span className="meta-pill mode">{linkedinConnection?.status || "DISCONNECTED"}</span>
          )}
        </div>

        {linkedinConnection?.connected ? (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              {linkedinConnection.profileImageUrl && (
                <img
                  src={linkedinConnection.profileImageUrl}
                  alt={linkedinConnection.displayName || "LinkedIn profile"}
                  style={{ width: 42, height: 42, borderRadius: "50%", objectFit: "cover" }}
                />
              )}
              <div>
                <strong>{linkedinConnection.displayName || linkedinConnection.authorUrn}</strong>
                <div style={{ fontSize: 12, opacity: 0.8 }}>
                  Scopes: {linkedinConnection.scopes.join(", ") || "openid, profile, w_member_social"}
                  {linkedinConnection.tokenExpiresAt && (
                    <> · Expires {new Date(linkedinConnection.tokenExpiresAt).toLocaleDateString()}</>
                  )}
                </div>
              </div>
            </div>
            <div>
              {!showDisconnectConfirm ? (
                <button
                  type="button"
                  className="outline"
                  onClick={() => setShowDisconnectConfirm(true)}
                >
                  <Unlink size={13} /> Disconnect
                </button>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 12 }}>Revoke stored token?</span>
                  <button
                    type="button"
                    className="primary"
                    disabled={disconnecting}
                    onClick={handleDisconnectLinkedIn}
                  >
                    {disconnecting ? "Disconnecting..." : "Confirm Disconnect"}
                  </button>
                  <button
                    type="button"
                    className="outline"
                    disabled={disconnecting}
                    onClick={() => setShowDisconnectConfirm(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, opacity: 0.85, maxWidth: 620 }}>
              Authorize LinkedIn via OAuth 2.0 (<code>openid</code>, <code>profile</code>, <code>email</code>, <code>w_member_social</code>) to publish approved drafts and images directly to your LinkedIn profile.
            </p>
            <button
              type="button"
              className="primary"
              disabled={linkedinConnecting}
              onClick={handleConnectLinkedIn}
            >
              {linkedinConnecting ? "Redirecting to LinkedIn..." : "Connect LinkedIn"}
            </button>
          </div>
        )}
      </div>

      {/* Entitlement & Provider Settings Bar */}
      <div className="panel studio-status-bar">
        <div className="studio-status-left">
          <div className="eyebrow">M3 AI CONTENT STUDIO · DRAFTS ONLY</div>
          <div className="entitlement-row">
            <ShieldCheck size={16} color="#ef4444" />
            <span>Free Generation Entitlement:</span>
            <span className={`entitlement-pill ${(entitlement?.status || "AVAILABLE").toLowerCase()}`}>
              {entitlement?.status || "AVAILABLE"}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="outline"
          onClick={() => setShowProviders((v) => !v)}
          style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
        >
          <KeyRound size={14} />
          {showProviders ? "Hide Provider Settings" : "BYOK Provider Settings"}
        </button>
      </div>

      {/* Collapsible BYOK Provider Settings */}
      {showProviders && (
        <div className="panel studio-providers-panel">
          <div className="panel-heading" style={{ marginBottom: 14 }}>
            <div>
              <div className="eyebrow">ENCRYPTED CREDENTIAL VAULT (AES-256-GCM)</div>
              <h2>Bring Your Own AI Keys</h2>
              <p>Keys are encrypted server-side and never returned in plaintext or forwarded to n8n.</p>
            </div>
          </div>

          <div className="providers-grid">
            <div className="provider-card">
              <div className="provider-card-head">
                <strong>OpenAI (Text Generation)</strong>
                {openAiConn ? (
                  <span className="provider-badge connected">{openAiConn.keyPreview}</span>
                ) : (
                  <span className="provider-badge missing">Not configured</span>
                )}
              </div>
              <div className="provider-input-row">
                <input
                  type="password"
                  placeholder="sk-..."
                  value={openAiKeyInput}
                  onChange={(e) => setOpenAiKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="primary"
                  disabled={savingProvider === "OPENAI"}
                  onClick={() => handleSaveProvider("OPENAI")}
                >
                  {savingProvider === "OPENAI" ? "Saving..." : "Save"}
                </button>
                {openAiConn && (
                  <button
                    type="button"
                    className="delete-btn"
                    title="Delete OpenAI Key"
                    onClick={() => handleDeleteProvider("OPENAI")}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>

            <div className="provider-card">
              <div className="provider-card-head">
                <strong>Google Gemini (2x Image Variations)</strong>
                {geminiConn ? (
                  <span className="provider-badge connected">{geminiConn.keyPreview}</span>
                ) : (
                  <span className="provider-badge missing">Not configured</span>
                )}
              </div>
              <div className="provider-input-row">
                <input
                  type="password"
                  placeholder="AIza..."
                  value={geminiKeyInput}
                  onChange={(e) => setGeminiKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="primary"
                  disabled={savingProvider === "GEMINI"}
                  onClick={() => handleSaveProvider("GEMINI")}
                >
                  {savingProvider === "GEMINI" ? "Saving..." : "Save"}
                </button>
                {geminiConn && (
                  <button
                    type="button"
                    className="delete-btn"
                    title="Delete Gemini Key"
                    onClick={() => handleDeleteProvider("GEMINI")}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Generation Composer */}
      <div className="panel studio-composer-panel">
        <div className="panel-heading">
          <div>
            <div className="eyebrow">GENERATE 1 LINKEDIN POST + 2 IMAGE VARIATIONS</div>
            <h2>AI Content Generator</h2>
            <p>Start from a fresh topic or ground your post in a completed M2 TinyFish research session.</p>
          </div>
          <div className="icon-orb">
            <Sparkles size={19} />
          </div>
        </div>

        <form onSubmit={handleGenerate} className="studio-form">
          <div className="studio-mode-row">
            <button
              type="button"
              className={`mode-option ${executionMode === "PLATFORM_FREE" ? "selected" : ""}`}
              onClick={() => setExecutionMode("PLATFORM_FREE")}
            >
              <span className="mode-icon auto"><Sparkles size={16} /></span>
              <span>
                <b>Platform Free Generation (1×)</b>
                <small>Uses platform AI Gateway ({entitlement?.status || "AVAILABLE"})</small>
              </span>
            </button>

            <button
              type="button"
              className={`mode-option ${executionMode === "BYOK" ? "selected" : ""}`}
              onClick={() => setExecutionMode("BYOK")}
            >
              <span className="mode-icon approve"><KeyRound size={16} /></span>
              <span>
                <b>Your Own API Keys (BYOK)</b>
                <small>
                  {openAiConn && geminiConn
                    ? "OpenAI + Gemini ready"
                    : "Configure OpenAI & Gemini keys"}
                </small>
              </span>
            </button>
          </div>

          <div className="studio-fields-grid">
            <div className="form-group">
              <label htmlFor="studio-research-select">GROUND IN M2 RESEARCH SESSION (OPTIONAL)</label>
              <select
                id="studio-research-select"
                className="sub-select"
                value={researchSessionId}
                onChange={(e) => {
                  const id = e.target.value;
                  setResearchSessionId(id);
                  const found = researchSessions.find((s) => s.id === id);
                  if (found && !topic.trim()) setTopic(found.topic);
                }}
                disabled={generating}
              >
                <option value="">— No research session (topic only) —</option>
                {researchSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.topic} ({s.mode} · {s._count?.sources ?? 0} sources)
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="studio-topic">TOPIC OR ANGLE</label>
              <input
                id="studio-topic"
                type="text"
                className="sub-input"
                placeholder="e.g. Why structured research prevents generic AI LinkedIn posts"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                disabled={generating}
              />
            </div>

            <div className="form-group">
              <label htmlFor="studio-audience">TARGET AUDIENCE</label>
              <input
                id="studio-audience"
                type="text"
                className="sub-input"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                disabled={generating}
              />
            </div>

            <div className="form-group">
              <label htmlFor="studio-tone">WRITING TONE</label>
              <input
                id="studio-tone"
                type="text"
                className="sub-input"
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                disabled={generating}
              />
            </div>
          </div>

          <div className="composer-footer" style={{ marginTop: 18 }}>
            <span>
              <span className="green-dot" /> Produces 1 editable draft + 1 editorial image (no publishing in M3)
            </span>
            <button type="submit" className="primary" disabled={generating}>
              {generating ? (
                <>
                  <RefreshCw size={15} className="spin" /> Generating post & image...
                </>
              ) : (
                <>
                  <Sparkles size={15} /> Generate Post & Image
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Active Job Workspace: Progress, 1 Post Image, Preview & Draft Editor */}
      {activeJob && (
        <div className="panel studio-workspace-panel">
          <div className="results-header">
            <div>
              <div className="eyebrow">GENERATION WORKSPACE</div>
              <h2>{activeJob.topic}</h2>
              <div className="results-meta">
                <span className="meta-pill mode">{activeJob.executionMode}</span>
                <span className={`meta-pill status ${activeJob.status.toLowerCase()}`}>{activeJob.status}</span>
                <span className="meta-pill date">
                  <Clock size={11} style={{ marginRight: 4 }} />
                  {new Date(activeJob.createdAt).toLocaleString()}
                </span>
              </div>
            </div>
            {(activeJob.status === "FAILED" || activeJob.status === "PARTIAL_FAILED") && (
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="primary"
                  disabled={retrying || activeJob.retryCount >= activeJob.maxRetries}
                  onClick={() => handleRetryJob(activeJob.id)}
                >
                  <RotateCcw size={14} /> {retrying ? "Retrying..." : `Retry (${activeJob.retryCount}/${activeJob.maxRetries})`}
                </button>
                {activeJob.executionMode === "PLATFORM_FREE" && (
                  <button
                    type="button"
                    className="outline"
                    onClick={() => handleRefundJob(activeJob.id)}
                  >
                    Abandon & Refund
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Generated Image Preview */}
          <div className="studio-images-section">
            <h3 className="sources-heading">
              <ImageIcon size={13} style={{ display: "inline", marginRight: 6 }} />
              GENERATED IMAGE ({activeJob.images.filter((i) => i.status === "READY").length}/1 READY)
            </h3>
            <div className="studio-images-grid">
              {activeJob.images.slice(0, 1).map((img) => {
                const isSelected = selectedImageId === img.id;
                return (
                  <div
                    key={img.id}
                    className={`variation-card ${isSelected ? "selected" : ""}`}
                    onClick={() => img.status === "READY" && setSelectedImageId(img.id)}
                  >
                    <div className="variation-head">
                      <strong>Post Image</strong>
                      <span className={`retrieval-status ${img.status === "READY" ? "fetched" : img.status === "FAILED" ? "failed" : "unknown"}`}>
                        {img.status}
                      </span>
                    </div>
                    {img.status === "READY" && img.previewUrl ? (
                      <img
                        src={img.previewUrl}
                        alt="Generated LinkedIn post visual"
                        className="variation-img"
                      />
                    ) : (
                      <div className="variation-placeholder">
                        {img.status === "FAILED" ? (img.errorMessage || "Image failed") : "Generating image..."}
                      </div>
                    )}
                    {img.promptUsed && <p className="variation-prompt">{img.promptUsed}</p>}
                    {img.status === "READY" && (
                      <div className="variation-select-label">
                        {isSelected ? "✓ Draft Image Selected" : "Click to attach to draft"}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Side-by-Side Draft Editor & LinkedIn Preview */}
          {activeJob.post && (
            <div className="studio-editor-grid">
              <form onSubmit={handleSaveDraft} className="draft-editor-form">
                <h3 className="sources-heading">
                  <FileText size={13} style={{ display: "inline", marginRight: 6 }} />
                  EDIT GENERATED DRAFT {activeJob.post.isEdited && <span className="edited-badge">EDITED</span>}
                </h3>

                <div className="form-group">
                  <label htmlFor="draft-title">DRAFT TITLE</label>
                  <input
                    id="draft-title"
                    type="text"
                    className="sub-input"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                  />
                </div>

                <div className="form-group" style={{ marginTop: 12 }}>
                  <label htmlFor="draft-body">POST CONTENT</label>
                  <textarea
                    id="draft-body"
                    className="draft-textarea"
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                  />
                </div>

                <div className="form-group" style={{ marginTop: 12 }}>
                  <label htmlFor="draft-hashtags">HASHTAGS</label>
                  <input
                    id="draft-hashtags"
                    type="text"
                    className="sub-input"
                    value={draftHashtags}
                    onChange={(e) => setDraftHashtags(e.target.value)}
                  />
                </div>

                <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "flex-end" }}>
                  <button type="submit" className="primary" disabled={savingDraft}>
                    <Save size={14} /> {savingDraft ? "Saving..." : "Save Draft"}
                  </button>
                  <button
                    type="button"
                    className="outline"
                    disabled={!linkedinConnection?.connected || publishing}
                    title={
                      linkedinConnection?.connected
                        ? "Review and publish this draft to LinkedIn"
                        : "Connect your LinkedIn account first"
                    }
                    onClick={() => setShowPublishConfirm(true)}
                  >
                    <Send size={14} /> Publish to LinkedIn
                  </button>
                </div>

                {showPublishConfirm && (
                  <div
                    role="dialog"
                    aria-label="Confirm LinkedIn Publish"
                    style={{
                      marginTop: 14,
                      padding: 14,
                      borderRadius: 8,
                      border: "1px solid rgba(10, 102, 194, 0.45)",
                      background: "rgba(10, 102, 194, 0.08)"
                    }}
                  >
                    <strong style={{ display: "block", marginBottom: 6 }}>Confirm Publish to LinkedIn</strong>
                    <p style={{ margin: "0 0 10px", fontSize: 13 }}>
                      This will publish <strong>{draftTitle || "your draft"}</strong> to{" "}
                      <strong>{linkedinConnection?.displayName || linkedinConnection?.authorUrn}</strong>.
                    </p>
                    {selectedPreviewImg && (
                      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, marginBottom: 10 }}>
                        <input
                          type="checkbox"
                          checked={includeImageOnPublish}
                          onChange={(e) => setIncludeImageOnPublish(e.target.checked)}
                        />
                        Include selected generated image
                      </label>
                    )}
                    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        className="outline"
                        disabled={publishing}
                        onClick={() => setShowPublishConfirm(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={publishing}
                        onClick={handlePublishToLinkedIn}
                      >
                        {publishing ? "Publishing..." : "Confirm & Publish"}
                      </button>
                    </div>
                  </div>
                )}
              </form>

              <div className="linkedin-preview-card">
                <h3 className="sources-heading">
                  <Layers size={13} style={{ display: "inline", marginRight: 6 }} />
                  LINKEDIN POST PREVIEW
                </h3>
                <div className="preview-box">
                  <div className="preview-title">{draftTitle}</div>
                  <div className="preview-body">{draftBody}</div>
                  {draftHashtags.trim() && <div className="preview-tags">{draftHashtags}</div>}
                  {selectedPreviewImg?.previewUrl && (
                    <img
                      src={selectedPreviewImg.previewUrl}
                      alt="Selected LinkedIn visual"
                      className="preview-selected-image"
                    />
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Generation History */}
      <div className="panel studio-history-panel">
        <div className="panel-heading" style={{ marginBottom: 14 }}>
          <div>
            <div className="eyebrow">GENERATION HISTORY</div>
            <h2>Saved Drafts & Jobs</h2>
          </div>
          <button type="button" className="outline" onClick={() => loadStudioData(false)}>
            <RefreshCw size={12} /> Refresh
          </button>
        </div>

        {jobs.length === 0 ? (
          <div className="empty-schedules">
            <Sparkles size={26} style={{ color: "#454f6b", margin: "0 auto 10px" }} />
            <p>No generation jobs yet. Generate your first LinkedIn post and editorial image above.</p>
          </div>
        ) : (
          <div className="sessions-table-wrap">
            <table className="sessions-table">
              <thead>
                <tr>
                  <th>TOPIC</th>
                  <th>MODE</th>
                  <th>STATUS</th>
                  <th>IMAGES</th>
                  <th>DATE</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr
                    key={job.id}
                    className={activeJob?.id === job.id ? "session-row active" : "session-row"}
                    onClick={() => {
                      setActiveJob(job);
                      hydrateDraftFields(job);
                    }}
                  >
                    <td>
                      <strong>{job.post?.title || job.topic}</strong>
                      <small>{job.topic}</small>
                    </td>
                    <td><span className="meta-pill mode">{job.executionMode}</span></td>
                    <td><span className={`meta-pill status ${job.status.toLowerCase()}`}>{job.status}</span></td>
                    <td>{job.images.filter((i) => i.status === "READY").length}/1</td>
                    <td><small>{new Date(job.createdAt).toLocaleDateString()}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* LinkedIn Publishing History */}
      <div className="panel studio-history-panel" style={{ marginTop: 16 }}>
        <div className="panel-heading" style={{ marginBottom: 14 }}>
          <div>
            <div className="eyebrow">PUBLISHING HISTORY</div>
            <h2>LinkedIn Publications</h2>
          </div>
        </div>

        {publishHistory.length === 0 ? (
          <div className="empty-schedules">
            <Send size={24} style={{ color: "#454f6b", margin: "0 auto 10px" }} />
            <p>No LinkedIn publications yet. Save and review a draft, then click Publish to LinkedIn.</p>
          </div>
        ) : (
          <div className="sessions-table-wrap">
            <table className="sessions-table">
              <thead>
                <tr>
                  <th>POST</th>
                  <th>ACCOUNT</th>
                  <th>STATUS</th>
                  <th>LINKEDIN ID</th>
                  <th>TIMESTAMP</th>
                </tr>
              </thead>
              <tbody>
                {publishHistory.map((rec) => (
                  <tr key={rec.id} className="session-row">
                    <td>
                      <strong>{rec.title}</strong>
                      {rec.errorMessage && (
                        <small style={{ color: "#f87171", display: "block" }}>{rec.errorMessage}</small>
                      )}
                    </td>
                    <td><small>{rec.authorUrn}</small></td>
                    <td>
                      <span className={`meta-pill status ${rec.status.toLowerCase()}`}>{rec.status}</span>
                    </td>
                    <td>
                      {rec.linkedinPostUrn ? (
                        rec.linkedinPostUrl ? (
                          <a
                            href={rec.linkedinPostUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                          >
                            <small>{rec.linkedinPostUrn}</small>
                            <ExternalLink size={12} />
                          </a>
                        ) : (
                          <small>{rec.linkedinPostUrn}</small>
                        )
                      ) : (
                        <small>—</small>
                      )}
                    </td>
                    <td>
                      <small>{new Date(rec.publishedAt || rec.createdAt).toLocaleString()}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
