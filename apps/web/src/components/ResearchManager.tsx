import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Search,
  Globe,
  ExternalLink,
  Trash2,
  Plus,
  X,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Clock,
  CheckCircle2,
  AlertCircle,
  FileText,
  Copy,
  Check,
  RefreshCw,
  BookOpen,
  Compass
} from "lucide-react";
import { api } from "../api/client";
import {
  type ResearchSession,
  type ResearchSource,
  type ResearchMode,
  ApiError
} from "../types/api";

export function normalizeRetrievalStatus(status?: string | null): {
  label: string;
  className: string;
} {
  const normalized = (status ?? "").trim().toUpperCase();
  if (normalized === "FETCHED" || normalized === "FAILED" || normalized === "FILTERED_SSRF") {
    return { label: normalized, className: normalized.toLowerCase() };
  }
  return { label: normalized || "UNKNOWN", className: "unknown" };
}

export interface ResearchManagerProps {
  initialActiveSession?: ResearchSession | null;
  initialSessions?: ResearchSession[];
}

export const ResearchManager: React.FC<ResearchManagerProps> = ({
  initialActiveSession = null,
  initialSessions = []
}) => {
  const [sessions, setSessions] = useState<ResearchSession[]>(initialSessions);
  const [activeSession, setActiveSession] = useState<ResearchSession | null>(initialActiveSession);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [researching, setResearching] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Form State
  const [mode, setMode] = useState<ResearchMode>("AUTO");
  const [topic, setTopic] = useState("");
  const [urls, setUrls] = useState<string[]>([""]);
  const [purpose, setPurpose] = useState("LinkedIn thought-leadership post");
  const [maxResults, setMaxResults] = useState(5);

  // UI state
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [expandedSourceIds, setExpandedSourceIds] = useState<Record<string, boolean>>({});

  const activeSessionRef = useRef<ResearchSession | null>(initialActiveSession);
  activeSessionRef.current = activeSession;
  const researchingRef = useRef(false);
  researchingRef.current = researching;

  const loadSessions = useCallback(async (autoSelect = false, isCancelled?: () => boolean) => {
    setLoadingSessions(true);
    try {
      const data = await api.getResearchSessions();
      if (isCancelled?.()) return;
      setSessions(data.sessions);
      // Auto-select latest completed session on initial mount if none selected and no run is in flight
      if (autoSelect && data.sessions.length > 0 && !activeSessionRef.current && !researchingRef.current) {
        const full = await api.getResearchSession(data.sessions[0].id);
        if (isCancelled?.() || activeSessionRef.current || researchingRef.current) return;
        setActiveSession(full.session);
      }
    } catch {
      // Fallback
    } finally {
      if (!isCancelled?.()) {
        setLoadingSessions(false);
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadSessions(true, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadSessions]);

  const handleSelectSession = async (id: string) => {
    try {
      setError(null);
      const data = await api.getResearchSession(id);
      setActiveSession(data.session);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Failed to load research session details.");
      }
    }
  };

  const handleDeleteSession = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (!confirm("Are you sure you want to delete this research session?")) return;
    setDeletingId(id);
    try {
      await api.deleteResearchSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSession?.id === id) {
        setActiveSession(null);
      }
      setSuccess("Research session deleted.");
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Failed to delete session.");
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleAddUrl = () => {
    if (urls.length >= 10) return;
    setUrls([...urls, ""]);
  };

  const handleRemoveUrl = (index: number) => {
    if (urls.length <= 1) {
      setUrls([""]);
      return;
    }
    setUrls(urls.filter((_, i) => i !== index));
  };

  const handleUrlChange = (index: number, val: string) => {
    const updated = [...urls];
    updated[index] = val;
    setUrls(updated);
  };

  const toggleSourceExpand = (id: string) => {
    setExpandedSourceIds((prev) => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const copyBrief = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedBrief(true);
    setTimeout(() => setCopiedBrief(false), 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    // Client-side validations
    if ((mode === "AUTO" || mode === "COMBINED") && topic.trim().length < 2) {
      setError("Please provide a research topic with at least 2 characters.");
      return;
    }

    const filteredUrls = urls.map((u) => u.trim()).filter((u) => u.length > 0);

    if (mode === "MANUAL" && filteredUrls.length === 0) {
      setError("Please provide at least 1 valid URL for manual research.");
      return;
    }

    // Validate URLs start with http:// or https://
    for (const u of filteredUrls) {
      try {
        const parsed = new URL(u);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          setError(`Invalid protocol in URL: ${u}. Only HTTP and HTTPS are permitted.`);
          return;
        }
      } catch {
        setError(`Malformed URL: ${u}. Must be a valid web address.`);
        return;
      }
    }

    setResearching(true);
    try {
      const payload = {
        mode,
        topic: topic.trim() || undefined,
        urls: filteredUrls.length > 0 ? filteredUrls : undefined,
        purpose: purpose.trim() || undefined,
        maxResults
      };

      const res = await api.startResearch(payload);
      setActiveSession(res.session);
      if (res.session.status === "FAILED") {
        setError(res.session.error || "Research failed during TinyFish execution.");
      } else {
        setSuccess("Research completed successfully via TinyFish API.");
      }
      // Refresh session history list without overwriting activeSession
      loadSessions(false);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Failed to execute research. Check server connectivity or TinyFish API key.");
      }
    } finally {
      setResearching(false);
    }
  };

  const quickTopics = [
    "AI agents replacing traditional automation workflows in 2026",
    "How engineering teams structure LLM prompt eval pipelines",
    "Key differences between RAG and agentic web retrieval",
    "PostgreSQL 16 performance optimizations for SaaS multi-tenancy"
  ];

  return (
    <div className="research-container">
      {/* Notifications */}
      {error && (
        <div className="status-notice error">
          <AlertCircle size={15} />
          <span>{error}</span>
          <button className="link-btn" style={{ marginLeft: "auto" }} onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {success && (
        <div className="status-notice success">
          <CheckCircle2 size={15} />
          <span>{success}</span>
          <button className="link-btn" style={{ marginLeft: "auto" }} onClick={() => setSuccess(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* Main Research Studio Form */}
      <div className="panel research-composer-panel">
        <div className="panel-heading">
          <div>
            <div className="eyebrow">TINYFISH RESEARCH AGENT · MILESTONE 2</div>
            <h2>AI Web Research Studio</h2>
            <p>
              Gather verified web intelligence, real-time facts, and source-grounded summaries before drafting LinkedIn posts.
            </p>
          </div>
          <div className="icon-orb">
            <Compass size={20} />
          </div>
        </div>

        {/* Mode Selector */}
        <div className="research-mode-picker">
          <div className="mode-heading">SELECT RESEARCH MODE</div>
          <div className="research-modes-grid">
            <div
              className={`research-mode-card ${mode === "AUTO" ? "selected" : ""}`}
              onClick={() => setMode("AUTO")}
            >
              <div className="mode-icon-wrap auto">
                <Search size={18} />
              </div>
              <div className="mode-card-content">
                <strong>Auto Search & Extract</strong>
                <p>TinyFish searches the web for relevant pages, extracts full markdown, and synthesizes key insights.</p>
              </div>
              <span className="mode-badge">Search + Fetch</span>
            </div>

            <div
              className={`research-mode-card ${mode === "MANUAL" ? "selected" : ""}`}
              onClick={() => setMode("MANUAL")}
            >
              <div className="mode-icon-wrap manual">
                <Globe size={18} />
              </div>
              <div className="mode-card-content">
                <strong>Targeted URLs</strong>
                <p>Supply up to 10 specific URLs. TinyFish fetches and extracts clean markdown from exact target articles.</p>
              </div>
              <span className="mode-badge">Direct Extraction</span>
            </div>

            <div
              className={`research-mode-card ${mode === "COMBINED" ? "selected" : ""}`}
              onClick={() => setMode("COMBINED")}
            >
              <div className="mode-icon-wrap combined">
                <BookOpen size={18} />
              </div>
              <div className="mode-card-content">
                <strong>Combined Discovery</strong>
                <p>Combines automated web search queries with your hand-picked priority URLs for comprehensive coverage.</p>
              </div>
              <span className="mode-badge">Hybrid</span>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="research-form">
          {/* Topic Input (AUTO and COMBINED) */}
          {(mode === "AUTO" || mode === "COMBINED") && (
            <div className="form-group" style={{ marginTop: 16 }}>
              <label htmlFor="research-topic">
                RESEARCH TOPIC OR QUESTION <small>(Required)</small>
              </label>
              <div className="input-wrap">
                <Search size={15} className="input-icon" />
                <input
                  id="research-topic"
                  type="text"
                  placeholder="e.g. State of AI Agent Orchestration and Tool Calling in 2026"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  disabled={researching}
                />
              </div>
              <div className="prompt-chips" style={{ marginTop: 8 }}>
                {quickTopics.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTopic(t)}
                    disabled={researching}
                  >
                    ✦ {t.slice(0, 42)}...
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Targeted URLs Input (MANUAL and COMBINED) */}
          {(mode === "MANUAL" || mode === "COMBINED") && (
            <div className="form-group" style={{ marginTop: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label>
                  TARGET URLS TO EXTRACT <small>({urls.filter(Boolean).length}/10 URLs)</small>
                </label>
                {urls.length < 10 && (
                  <button
                    type="button"
                    className="add-url-inline-btn"
                    onClick={handleAddUrl}
                    disabled={researching}
                  >
                    <Plus size={13} /> Add URL
                  </button>
                )}
              </div>
              <div className="urls-list">
                {urls.map((u, idx) => (
                  <div key={idx} className="url-row-input">
                    <div className="input-wrap" style={{ flex: 1 }}>
                      <Globe size={14} className="input-icon" />
                      <input
                        type="url"
                        placeholder="https://example.com/article-or-report"
                        value={u}
                        onChange={(e) => handleUrlChange(idx, e.target.value)}
                        disabled={researching}
                      />
                    </div>
                    <button
                      type="button"
                      className="remove-url-btn"
                      onClick={() => handleRemoveUrl(idx)}
                      disabled={researching}
                      title="Remove URL"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Secondary Controls: Purpose & Max Results */}
          <div className="research-sub-controls">
            <div className="form-group">
              <label htmlFor="research-purpose">RESEARCH PURPOSE / PERSPECTIVE</label>
              <input
                id="research-purpose"
                type="text"
                className="sub-input"
                placeholder="e.g. Technical insight for LinkedIn thought-leadership"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                disabled={researching}
              />
            </div>

            {(mode === "AUTO" || mode === "COMBINED") && (
              <div className="form-group" style={{ width: 140 }}>
                <label htmlFor="max-results">MAX SOURCES</label>
                <select
                  id="max-results"
                  className="sub-select"
                  value={maxResults}
                  onChange={(e) => setMaxResults(Number(e.target.value))}
                  disabled={researching}
                >
                  <option value={3}>3 sources</option>
                  <option value={5}>5 sources</option>
                  <option value={8}>8 sources</option>
                  <option value={10}>10 sources</option>
                </select>
              </div>
            )}
          </div>

          <div className="composer-footer" style={{ marginTop: 20 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="green-dot" />
              TinyFish API integration active · Isolated per tenant
            </span>
            <button
              type="submit"
              className="primary"
              disabled={researching}
            >
              {researching ? (
                <>
                  <RefreshCw size={15} className="spin" /> Researching web...
                </>
              ) : (
                <>
                  <Sparkles size={15} /> Execute Research
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Active Research Output Section */}
      {activeSession && (
        <div className="panel research-results-panel" style={{ marginTop: 20 }}>
          <div className="results-header">
            <div>
              <div className="eyebrow">RESEARCH EVIDENCE & SYNTHESIS</div>
              <h2>{activeSession.topic || "Manual URL Extraction"}</h2>
              <div className="results-meta">
                <span className="meta-pill mode">{activeSession.mode}</span>
                <span className={`meta-pill status ${activeSession.status.toLowerCase()}`}>
                  {activeSession.status}
                </span>
                <span className="meta-pill date">
                  <Clock size={11} style={{ marginRight: 4 }} />
                  {new Date(activeSession.createdAt).toLocaleString()}
                </span>
                <span className="meta-pill sources-count">
                  {activeSession.sources?.length ?? 0} sources extracted
                </span>
              </div>
            </div>
            {activeSession.summary && (
              <button
                className="outline copy-btn"
                onClick={() => copyBrief(activeSession.summary || "")}
                title="Copy Executive Summary to Clipboard"
              >
                {copiedBrief ? <Check size={14} color="#67d6ad" /> : <Copy size={14} />}
                {copiedBrief ? "Copied Brief" : "Copy Brief"}
              </button>
            )}
          </div>

          {/* Executive Brief Box */}
          {activeSession.summary && (
            <div className="executive-brief-card">
              <div className="brief-title">
                <Sparkles size={16} />
                <strong>Executive Research Brief</strong>
              </div>
              <div className="brief-content">
                {activeSession.summary.split("\n\n").map((para, i) => (
                  <p key={i}>{para}</p>
                ))}
              </div>
            </div>
          )}

          {/* Sources Accordion List */}
          <div className="sources-container">
            <h3 className="sources-heading">
              EXTRACTED SOURCES ({activeSession.sources?.length ?? 0})
            </h3>

            {(!activeSession.sources || activeSession.sources.length === 0) ? (
              <div className="empty-sources">No sources were retrieved in this session.</div>
            ) : (
              <div className="sources-list">
                {activeSession.sources.map((source: ResearchSource, index: number) => {
                  const isExpanded = !!expandedSourceIds[source.id];
                  return (
                    <div key={source.id} className="source-card">
                      <div
                        className="source-card-header"
                        onClick={() => toggleSourceExpand(source.id)}
                      >
                        <div className="source-number">#{index + 1}</div>
                        <div className="source-info">
                          <div className="source-title-row">
                            <span className="source-title">
                              {source.title || "Untitled Document"}
                            </span>
                            {source.siteName && (
                              <span className="site-badge">{source.siteName}</span>
                            )}
                          </div>
                          <a
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="source-url"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Globe size={11} />
                            {source.url}
                            <ExternalLink size={10} style={{ marginLeft: 3 }} />
                          </a>
                        </div>
                        <div className="source-actions">
                          {(() => {
                            const statusBadge = normalizeRetrievalStatus(source.retrievalStatus);
                            return (
                              <span className={`retrieval-status ${statusBadge.className}`}>
                                {statusBadge.label}
                              </span>
                            );
                          })()}
                          <button className="expand-btn" aria-label="Toggle details">
                            {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </button>
                        </div>
                      </div>

                      {/* Snippet preview */}
                      {source.snippet && !isExpanded && (
                        <div className="source-snippet">{source.snippet}</div>
                      )}

                      {/* Expanded Full Markdown / Extracted Content */}
                      {isExpanded && (
                        <div className="source-expanded-body">
                          {source.summary && (
                            <div className="source-summary-block">
                              <strong>Key Takeaways:</strong>
                              <p>{source.summary}</p>
                            </div>
                          )}

                          {source.errorMessage && (
                            <div className="source-error-notice">
                              <AlertCircle size={14} />
                              <span>Extraction Warning: {source.errorMessage}</span>
                            </div>
                          )}

                          <div className="extracted-text-section">
                            <div className="text-header">
                              <FileText size={13} />
                              <span>Full Extracted Markdown (Trimmed for M3 Context)</span>
                              <span className="char-count">
                                {source.extractedContent ? `${source.extractedContent.length} chars` : "0 chars"}
                              </span>
                            </div>
                            <pre className="extracted-pre">
                              {source.extractedContent || "No extracted content available."}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* History of Past Research Sessions */}
      <div className="panel research-history-panel" style={{ marginTop: 24 }}>
        <div className="panel-heading" style={{ marginBottom: 16 }}>
          <div>
            <div className="eyebrow">PERSISTENT RESEARCH ARCHIVE</div>
            <h2>Previous Research Sessions</h2>
            <p>Database-backed research sessions saved in PostgreSQL for future content generation.</p>
          </div>
          <button
            className="outline"
            onClick={() => loadSessions(false)}
            disabled={loadingSessions}
            style={{ display: "flex", alignItems: "center", gap: 6 }}
          >
            <RefreshCw size={12} className={loadingSessions ? "spin" : ""} /> Refresh
          </button>
        </div>

        {sessions.length === 0 ? (
          <div className="empty-schedules">
            <Search size={28} style={{ color: "#454f6b", margin: "0 auto 10px" }} />
            <p>No research sessions found. Run your first query above to extract web intelligence.</p>
          </div>
        ) : (
          <div className="sessions-table-wrap">
            <table className="sessions-table">
              <thead>
                <tr>
                  <th>TOPIC / QUERY</th>
                  <th>MODE</th>
                  <th>SOURCES</th>
                  <th>STATUS</th>
                  <th>DATE</th>
                  <th style={{ textAlign: "right" }}>ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((sess) => {
                  const isCurrent = activeSession?.id === sess.id;
                  return (
                    <tr
                      key={sess.id}
                      className={isCurrent ? "session-row active" : "session-row"}
                      onClick={() => handleSelectSession(sess.id)}
                    >
                      <td>
                        <strong>{sess.topic || "Manual URL Extraction"}</strong>
                        {sess.purpose && <small>{sess.purpose}</small>}
                      </td>
                      <td>
                        <span className="meta-pill mode">{sess.mode}</span>
                      </td>
                      <td>
                        <span className="source-count-badge">
                          {sess._count?.sources ?? sess.sources?.length ?? 0} sources
                        </span>
                      </td>
                      <td>
                        <span className={`pill ${sess.status === "COMPLETED" ? "published" : "draft"}`}>
                          {sess.status}
                        </span>
                      </td>
                      <td>
                        <small>{new Date(sess.createdAt).toLocaleDateString()}</small>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          className="delete-btn"
                          disabled={deletingId === sess.id}
                          onClick={(e) => handleDeleteSession(e, sess.id)}
                          title="Delete session"
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
