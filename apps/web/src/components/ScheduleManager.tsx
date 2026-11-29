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
  Power
} from "lucide-react";
import { api } from "../api/client";
import { ApiError, type PublishingSchedule, type PublishingMode } from "../types/api";

interface ScheduleManagerProps {
  schedules: PublishingSchedule[];
  loading: boolean;
  onRefresh: () => Promise<void>;
}

export const ScheduleManager: React.FC<ScheduleManagerProps> = ({
  schedules,
  loading,
  onRefresh
}) => {
  const [scheduleName, setScheduleName] = useState("Weekday career posts");
  const [scheduleTime, setScheduleTime] = useState("09:00");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [publishingMode, setPublishingMode] = useState<PublishingMode>("REQUIRE_APPROVAL");
  const [submitting, setSubmitting] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Time to cron converter (Monday-Friday at chosen HH:MM)
  const getCronFromTime = (timeStr: string) => {
    const [hours, minutes] = timeStr.split(":");
    const h = parseInt(hours || "9", 10);
    const m = parseInt(minutes || "0", 10);
    return `${m} ${h} * * 1-5`;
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
      const cronExpression = getCronFromTime(scheduleTime);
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
            Configure recurring triggers stored securely in your database. Each schedule maintains its own independent publishing mode.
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
            Publish time (Mon-Fri)
            <input
              type="time"
              value={scheduleTime}
              onChange={(e) => setScheduleTime(e.target.value)}
              disabled={submitting}
              required
            />
          </label>
          <label>
            Timezone
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              disabled={submitting}
            >
              <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
              <option value="America/New_York">America/New_York (EST)</option>
              <option value="America/Los_Angeles">America/Los_Angeles (PST)</option>
              <option value="Europe/London">Europe/London (GMT)</option>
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
              return (
                <div
                  key={schedule.id}
                  className={`schedule-card ${schedule.enabled ? "active" : "disabled"}`}
                >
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
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
