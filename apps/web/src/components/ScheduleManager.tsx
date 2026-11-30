import React, { useState } from "react";
import {
  CalendarDays,
  Zap,
  Activity,
  Plus,
  Trash2,
  Clock,
  Globe,
  AlertCircle,
  CheckCircle2,
  Power,
  Edit2,
  X,
  Save
} from "lucide-react";
import { api } from "../api/client";
import { ApiError, type PublishingSchedule, type PublishingMode } from "../types/api";

interface ScheduleManagerProps {
  schedules: PublishingSchedule[];
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type RecurrenceChoice = "WEEKDAYS" | "DAILY" | "CUSTOM";

export const ScheduleManager: React.FC<ScheduleManagerProps> = ({
  schedules,
  loading,
  onRefresh
}) => {
  const [scheduleName, setScheduleName] = useState("Weekday career posts");
  const [scheduleTime, setScheduleTime] = useState("09:00");
  const [recurrence, setRecurrence] = useState<RecurrenceChoice>("WEEKDAYS");
  const [customCron, setCustomCron] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [publishingMode, setPublishingMode] = useState<PublishingMode>("REQUIRE_APPROVAL");
  const [submitting, setSubmitting] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCron, setEditCron] = useState("");
  const [editTimezone, setEditTimezone] = useState("");

  const computeCron = (choice: RecurrenceChoice, timeStr: string, manualCron: string) => {
    if (choice === "CUSTOM") return manualCron.trim();
    const [hours, minutes] = timeStr.split(":");
    const h = parseInt(hours || "9", 10);
    const m = parseInt(minutes || "0", 10);
    if (choice === "DAILY") return `${m} ${h} * * *`;
    return `${m} ${h} * * 1-5`; // WEEKDAYS (Monday - Friday)
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (scheduleName.trim().length < 2) {
      setError("Please enter a schedule name with at least 2 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const cronExpression = computeCron(recurrence, scheduleTime, customCron);
      await api.createSchedule({
        name: scheduleName.trim(),
        timezone,
        cronExpression,
        enabled: true,
        publishingMode
      });
      setSuccess(`Schedule "${scheduleName}" created successfully.`);
      setScheduleName("");
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create schedule.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (schedule: PublishingSchedule) => {
    setActionId(schedule.id);
    setError(null);
    setSuccess(null);
    try {
      await api.updateSchedule(schedule.id, { enabled: !schedule.enabled });
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to toggle schedule.");
    } finally {
      setActionId(null);
    }
  };

  const handleModeChange = async (schedule: PublishingSchedule, newMode: PublishingMode) => {
    if (schedule.publishingMode === newMode) return;
    setActionId(schedule.id);
    setError(null);
    setSuccess(null);
    try {
      await api.updateSchedule(schedule.id, { publishingMode: newMode });
      setSuccess(`Updated "${schedule.name}" mode to ${newMode === "AUTO_PUBLISH" ? "Auto Publish" : "Require Approval"}.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to update publishing mode.");
    } finally {
      setActionId(null);
    }
  };

  const startEditing = (schedule: PublishingSchedule) => {
    setEditingId(schedule.id);
    setEditName(schedule.name);
    setEditCron(schedule.cronExpression);
    setEditTimezone(schedule.timezone);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditName("");
    setEditCron("");
    setEditTimezone("");
  };

  const saveEditing = async (id: string) => {
    setActionId(id);
    setError(null);
    setSuccess(null);
    try {
      await api.updateSchedule(id, {
        name: editName.trim(),
        cronExpression: editCron.trim(),
        timezone: editTimezone.trim()
      });
      setSuccess("Schedule updated successfully.");
      cancelEditing();
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to update schedule.");
    } finally {
      setActionId(null);
    }
  };

  const handleDelete = async (schedule: PublishingSchedule) => {
    if (!window.confirm(`Are you sure you want to delete "${schedule.name}"?`)) return;
    setActionId(schedule.id);
    setError(null);
    setSuccess(null);
    try {
      await api.deleteSchedule(schedule.id);
      setSuccess(`Schedule "${schedule.name}" deleted.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to delete schedule.");
    } finally {
      setActionId(null);
    }
  };

  return (
    <section className="panel schedule-panel">
      <div className="posts-header">
        <div>
          <div className="eyebrow">PERSISTENT AUTOMATION</div>
          <h2>Schedule Management</h2>
          <p className="schedule-description">
            Configure recurring triggers stored securely in PostgreSQL. Each schedule maintains an independent publishing mode.
          </p>
        </div>
        <CalendarDays size={20} />
      </div>

      {error && (
        <div className="status-notice error">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="status-notice success">
          <CheckCircle2 size={16} />
          <span>{success}</span>
        </div>
      )}

      {/* CREATE FORM */}
      <form onSubmit={handleCreate} className="schedule-create-form">
        <div className="schedule-fields">
          <label>
            Schedule name
            <input
              value={scheduleName}
              onChange={(e) => setScheduleName(e.target.value)}
              placeholder="e.g. Mon-Fri Engineering Post"
              disabled={submitting}
              required
            />
          </label>
          <label>
            Recurrence
            <select
              value={recurrence}
              onChange={(e) => setRecurrence(e.target.value as RecurrenceChoice)}
              disabled={submitting}
            >
              <option value="WEEKDAYS">Every Weekday (Mon–Fri)</option>
              <option value="DAILY">Every Day (Mon–Sun)</option>
              <option value="CUSTOM">Custom Cron Expression</option>
            </select>
          </label>
          {recurrence === "CUSTOM" ? (
            <label>
              Cron Expression (5 fields)
              <input
                value={customCron}
                onChange={(e) => setCustomCron(e.target.value)}
                placeholder="0 9 * * 1-5"
                disabled={submitting}
                required
              />
            </label>
          ) : (
            <label>
              Publish time
              <input
                type="time"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                disabled={submitting}
                required
              />
            </label>
          )}
          <label>
            Timezone (IANA)
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              disabled={submitting}
            >
              <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
              <option value="America/New_York">America/New_York (EST/EDT)</option>
              <option value="America/Los_Angeles">America/Los_Angeles (PST/PDT)</option>
              <option value="Europe/London">Europe/London (GMT/BST)</option>
              <option value="UTC">UTC</option>
            </select>
          </label>
        </div>

        <div className="mode-heading">EXECUTION PUBLISHING MODE</div>
        <div className="mode-options">
          <button
            type="button"
            className={`mode-option ${publishingMode === "AUTO_PUBLISH" ? "selected" : ""}`}
            onClick={() => setPublishingMode("AUTO_PUBLISH")}
            disabled={submitting}
          >
            <span className="mode-icon auto">
              <Zap size={17} />
            </span>
            <span>
              <b>Publish automatically</b>
              <small>Publish directly to LinkedIn after content and image generation completes.</small>
            </span>
            <span className="mode-radio">{publishingMode === "AUTO_PUBLISH" ? "●" : "○"}</span>
          </button>
          <button
            type="button"
            className={`mode-option ${publishingMode === "REQUIRE_APPROVAL" ? "selected" : ""}`}
            onClick={() => setPublishingMode("REQUIRE_APPROVAL")}
            disabled={submitting}
          >
            <span className="mode-icon approve">
              <Activity size={17} />
            </span>
            <span>
              <b>Ask me before publishing (Recommended)</b>
              <small>Save generated draft to your review queue and send notification.</small>
            </span>
            <span className="mode-radio">{publishingMode === "REQUIRE_APPROVAL" ? "●" : "○"}</span>
          </button>
        </div>

        <div className="schedule-actions">
          <span>
            Selected Mode:{" "}
            <b>{publishingMode === "AUTO_PUBLISH" ? "Automatic Publishing" : "Require Approval"}</b>
          </span>
          <button type="submit" className="primary" disabled={submitting}>
            {submitting ? "Saving to Database..." : "Save schedule to PostgreSQL"}{" "}
            <Plus size={15} />
          </button>
        </div>
      </form>

      {/* SCHEDULES LIST */}
      <div className="schedules-list-container">
        <div className="schedules-list-header">
          <h3>Your Active & Configured Schedules ({schedules.length})</h3>
          {loading && <span className="loading-badge">Refreshing...</span>}
        </div>

        {schedules.length === 0 ? (
          <div className="empty-schedules">
            <Clock size={28} />
            <p>No schedules saved in the database yet. Create your first schedule above.</p>
          </div>
        ) : (
          <div className="schedules-grid">
            {schedules.map((schedule) => {
              const isWorking = actionId === schedule.id;
              const isEditing = editingId === schedule.id;

              return (
                <div
                  key={schedule.id}
                  className={`schedule-card ${schedule.enabled ? "active" : "disabled"}`}
                >
                  {isEditing ? (
                    <div className="edit-form-wrap" style={{ display: "grid", gap: 8 }}>
                      <label style={{ fontSize: 10, color: "#a8b0c5" }}>
                        Name:
                        <input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          style={{ width: "100%", height: 30, background: "#0a0a0d", border: "1px solid #2b2b34", color: "#fff", borderRadius: 4, padding: "0 6px" }}
                        />
                      </label>
                      <label style={{ fontSize: 10, color: "#a8b0c5" }}>
                        Cron (5 fields):
                        <input
                          value={editCron}
                          onChange={(e) => setEditCron(e.target.value)}
                          style={{ width: "100%", height: 30, background: "#0a0a0d", border: "1px solid #2b2b34", color: "#fff", borderRadius: 4, padding: "0 6px" }}
                        />
                      </label>
                      <label style={{ fontSize: 10, color: "#a8b0c5" }}>
                        Timezone:
                        <input
                          value={editTimezone}
                          onChange={(e) => setEditTimezone(e.target.value)}
                          style={{ width: "100%", height: 30, background: "#0a0a0d", border: "1px solid #2b2b34", color: "#fff", borderRadius: 4, padding: "0 6px" }}
                        />
                      </label>
                      <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                        <button
                          type="button"
                          className="primary"
                          style={{ padding: "4px 10px", fontSize: 10 }}
                          disabled={isWorking}
                          onClick={() => saveEditing(schedule.id)}
                        >
                          <Save size={12} /> Save
                        </button>
                        <button
                          type="button"
                          className="outline"
                          style={{ padding: "4px 10px", fontSize: 10 }}
                          disabled={isWorking}
                          onClick={cancelEditing}
                        >
                          <X size={12} /> Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="card-top">
                        <div>
                          <h4>{schedule.name}</h4>
                          <div className="schedule-meta">
                            <span className="meta-tag">
                              <Clock size={13} /> {schedule.cronExpression}
                            </span>
                            <span className="meta-tag">
                              <Globe size={13} /> {schedule.timezone}
                            </span>
                          </div>
                        </div>
                        <button
                          className={`power-btn ${schedule.enabled ? "on" : "off"}`}
                          title={schedule.enabled ? "Disable schedule" : "Enable schedule"}
                          disabled={isWorking}
                          onClick={() => handleToggle(schedule)}
                        >
                          <Power size={14} />
                          {schedule.enabled ? "Enabled" : "Paused"}
                        </button>
                      </div>

                      <div className="card-middle">
                        <span className="mode-label">Mode:</span>
                        <div className="mini-mode-selector">
                          <button
                            type="button"
                            className={`mini-pill ${
                              schedule.publishingMode === "AUTO_PUBLISH" ? "active-auto" : ""
                            }`}
                            disabled={isWorking}
                            onClick={() => handleModeChange(schedule, "AUTO_PUBLISH")}
                          >
                            <Zap size={12} /> Auto Publish
                          </button>
                          <button
                            type="button"
                            className={`mini-pill ${
                              schedule.publishingMode === "REQUIRE_APPROVAL" ? "active-approve" : ""
                            }`}
                            disabled={isWorking}
                            onClick={() => handleModeChange(schedule, "REQUIRE_APPROVAL")}
                          >
                            <Activity size={12} /> Approval Required
                          </button>
                        </div>
                      </div>

                      <div className="card-bottom">
                        <span className="created-date">
                          Created: {new Date(schedule.createdAt).toLocaleDateString()}
                        </span>
                        <div style={{ display: "flex", gap: 8 }}>
                          <button
                            className="text-button"
                            style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, cursor: "pointer" }}
                            disabled={isWorking}
                            onClick={() => startEditing(schedule)}
                          >
                            <Edit2 size={12} /> Edit
                          </button>
                          <button
                            className="delete-btn"
                            title="Delete schedule"
                            disabled={isWorking}
                            onClick={() => handleDelete(schedule)}
                          >
                            <Trash2 size={14} /> Delete
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
