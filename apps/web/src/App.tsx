import React, { useEffect, useState, useCallback } from "react";
import {
  Activity, CalendarDays, ChartNoAxesCombined, ChevronDown, CircleHelp,
  FileText, Image, LayoutDashboard, Menu, Plus, Search, Send, Settings,
  Sparkles, WandSparkles, Workflow, Zap, LogOut, X
} from "lucide-react";
import { useAuth } from "./context/AuthContext";
import { AuthModal } from "./components/AuthModal";
import { ScheduleManager } from "./components/ScheduleManager";
import { ResearchManager } from "./components/ResearchManager";
import { AiStudioManager } from "./components/AiStudioManager";
import { api } from "./api/client";
import type { PublishingSchedule } from "./types/api";

type Health = "checking" | "online" | "offline";

const recentPosts = [
  { title: "Your portfolio is not a collection of certificates", date: "Today · 9:30 AM", status: "Draft", tone: "draft", reach: "—" },
  { title: "Five ways to make your first internship count", date: "Yesterday · 4:00 PM", status: "Published", tone: "published", reach: "1.2k" },
  { title: "What recruiters actually learn from GitHub", date: "Nov 26 · 6:00 PM", status: "Scheduled", tone: "scheduled", reach: "—" }
];

export function Dashboard() {
  const { user, logout } = useAuth();
  const [currentTab, setCurrentTab] = useState<"overview" | "research" | "studio">("overview");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [health, setHealth] = useState<Health>("checking");
  const [topic, setTopic] = useState("");
  const [generating, setGenerating] = useState(false);
  const [message, setMessage] = useState("");
  const [schedules, setSchedules] = useState<PublishingSchedule[]>([]);
  const [schedulesLoading, setSchedulesLoading] = useState(false);

  // Check health
  useEffect(() => {
    api.getHealth()
      .then(() => setHealth("online"))
      .catch(() => setHealth("offline"));
  }, []);

  // Fetch persistent user schedules
  const loadSchedules = useCallback(async () => {
    setSchedulesLoading(true);
    try {
      const data = await api.getSchedules();
      setSchedules(data.schedules);
    } catch {
      // Fallback
    } finally {
      setSchedulesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      loadSchedules();
    }
  }, [user, loadSchedules]);

  async function generateDraft() {
    if (topic.trim().length < 3) {
      setMessage("Enter a topic with at least 3 characters.");
      return;
    }
    setGenerating(true);
    setMessage("");
    try {
      const response = await fetch("/api/posts/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic, audience: "Students and early-career professionals", tone: "conversational" })
      });
      const data = await response.json();
      setMessage(data.message ?? data.error ?? "Request completed.");
    } catch {
      setMessage("Could not reach the backend. Check that the API is running.");
    } finally {
      setGenerating(false);
    }
  }

  const userInitial = (user?.displayName || user?.email || "U").slice(0, 1).toUpperCase();
  const activeSchedulesCount = schedules.filter((s) => s.enabled).length;
  const selectTab = (tab: "overview" | "research" | "studio") => {
    setCurrentTab(tab);
    setMobileNavOpen(false);
  };

  return (
    <div className="shell">
      {mobileNavOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside className={mobileNavOpen ? "sidebar open" : "sidebar"}>
        <div className="brand">
          <div className="brand-mark"><WandSparkles size={19} /></div>
          <div><strong>LinkedIn AI</strong><span>STUDIO</span></div>
          <button
            type="button"
            className="icon-button mobile-close"
            aria-label="Close menu"
            onClick={() => setMobileNavOpen(false)}
          >
            <X size={17} />
          </button>
        </div>
        <div className="workspace">
          <div className="avatar">{userInitial}</div>
          <div><b>{user?.displayName || "Personal Workspace"}</b><small title={user?.email}>{user?.email}</small></div>
          <ChevronDown size={15}/>
        </div>
        <p className="nav-label">WORKSPACE</p>
        <nav>
          <a
            className={currentTab === "overview" ? "active" : ""}
            onClick={() => selectTab("overview")}
            style={{ cursor: "pointer" }}
          >
            <LayoutDashboard size={17}/> Overview
          </a>
          <a
            className={currentTab === "research" ? "active" : ""}
            onClick={() => selectTab("research")}
            style={{ cursor: "pointer" }}
          >
            <Search size={17}/> AI Web Research <span className="new">M2</span>
          </a>
          <a
            className={currentTab === "studio" ? "active" : ""}
            onClick={() => selectTab("studio")}
            style={{ cursor: "pointer" }}
          >
            <Sparkles size={17}/> AI Content Studio <span className="new">M3</span>
          </a>
          <a><FileText size={17}/> My Posts</a>
          <a><CalendarDays size={17}/> Content Calendar</a>
          <a><Image size={17}/> Media Library</a>
          <a><Workflow size={17}/> Automations</a>
          <a><ChartNoAxesCombined size={17}/> Analytics</a>
        </nav>
        <div className="sidebar-bottom">
          <div className="help"><CircleHelp size={17}/><div><b>Need a hand?</b><small>Read the documentation</small></div></div>
          <a><Settings size={17}/> Settings</a>
          <div className="user">
            <div className="avatar">{userInitial}</div>
            <div>
              <b>{user?.displayName || "Workspace"}</b>
              <button className="user-menu-btn" onClick={() => logout()}>
                <LogOut size={11} style={{ display: "inline", marginRight: 4 }} /> Sign out
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button mobile-menu"
            aria-label="Open menu"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen((open) => !open)}
          >
            <Menu size={19}/>
          </button>
          <div className="crumb">
            Workspace <span>/</span> <b>{currentTab === "overview" ? "Overview" : currentTab === "research" ? "AI Web Research Studio (M2)" : "AI Content Studio (M3)"}</b>
          </div>
          <div className="top-actions">
            <div className="search"><Search size={15}/><span>Search anything...</span><kbd>⌘ K</kbd></div>
            <button className="icon-button"><Activity size={18}/></button>
            <button className="avatar top-avatar" onClick={() => logout()} title="Click to sign out">{userInitial}</button>
          </div>
        </header>

        <div className="content">
          {currentTab === "research" ? (
            <ResearchManager />
          ) : currentTab === "studio" ? (
            <AiStudioManager />
          ) : (
            <>
              <section className="welcome">
                <div>
                  <div className="eyebrow"><span className="spark-dot"/> YOUR CONTENT COMMAND CENTER</div>
                  <h1>Welcome back, <em>{user?.displayName || user?.email?.split("@")[0]}.</em></h1>
                  <p>Plan smarter, create faster, and manage persistent LinkedIn automations.</p>
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button className="outline" onClick={() => setCurrentTab("research")}>
                    <Search size={15}/> Research with TinyFish
                  </button>
                  <button className="primary" onClick={() => document.getElementById("topic")?.focus()}>
                    <Plus size={17}/> Create a post
                  </button>
                </div>
              </section>

              <section className="stats">
                <div className="stat-card">
                  <div className="stat-top"><span>Posts created</span><FileText size={17}/></div>
                  <strong>24</strong>
                  <small><span className="positive">↑ 12%</span> vs. last month</small>
                  <div className="sparkline"><i/><i/><i/><i/><i/><i/><i/><i/></div>
                </div>
                <div className="stat-card">
                  <div className="stat-top"><span>Published</span><Send size={17}/></div>
                  <strong>18</strong>
                  <small><span className="positive">↑ 8%</span> vs. last month</small>
                  <div className="barline"><i/><i/><i/><i/><i/><i/><i/><i/></div>
                </div>
                <div className="stat-card">
                  <div className="stat-top"><span>Active Schedules</span><CalendarDays size={17}/></div>
                  <strong>{activeSchedulesCount}</strong>
                  <small>Across PostgreSQL database</small>
                  <div className="schedule-dots"><i/><i/><i/><i/><i/><i/></div>
                </div>
                <div className="stat-card">
                  <div className="stat-top"><span>Automation status</span><Zap size={17}/></div>
                  <strong className="status-word">
                    <span className={health === "online" ? "status-dot online" : "status-dot"}/>
                    {health === "checking" ? "Checking" : health === "online" ? "Connected" : "Offline"}
                  </strong>
                  <small>{health === "online" ? "API health check passed" : "Connect the local API server"}</small>
                  <div className="connection-line"/>
                </div>
              </section>

              <section className="grid-main">
                <div className="panel composer">
                  <div className="panel-heading">
                    <div>
                      <div className="eyebrow">AI CONTENT STUDIO</div>
                      <h2>What do you want to talk about?</h2>
                      <p>Turn an idea into a LinkedIn-ready post.</p>
                    </div>
                    <div className="icon-orb"><Sparkles size={19}/></div>
                  </div>
                  <label htmlFor="topic">YOUR TOPIC OR IDEA</label>
                  <textarea id="topic" value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="e.g. Why building projects matters more than collecting certificates..."/>
                  <div className="prompt-chips">
                    <button onClick={() => setTopic("How students can build a strong GitHub portfolio")}>✦ Student career</button>
                    <button onClick={() => setTopic("Lessons from building an AI automation project")}>✦ Project lessons</button>
                    <button onClick={() => setTopic("Skills recruiters look for in fresh graduates")}>✦ Career insights</button>
                  </div>
                  <div className="composer-footer">
                    <span><span className="green-dot"/> TinyFish Research + n8n AI engine</span>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        className="outline"
                        type="button"
                        onClick={() => setCurrentTab("research")}
                        style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
                      >
                        <Search size={14}/> Research topic ↗
                      </button>
                      <button className="primary" onClick={generateDraft} disabled={generating}>
                        {generating ? "Checking..." : "Generate post"} <Sparkles size={16}/>
                      </button>
                    </div>
                  </div>
                  {message && <p className="notice">{message}</p>}
                </div>

                <div className="panel workflow-panel">
                  <div className="panel-heading">
                    <div>
                      <div className="eyebrow">AUTOMATION PIPELINE</div>
                      <h2>Your workflow</h2>
                      <p>Your n8n engine, connected to your PostgreSQL schedules.</p>
                    </div>
                    <div className="n8n-mark">n8n</div>
                  </div>
                  <div className="workflow-visual">
                    <div className="flow-node">
                      <div className="flow-icon purple"><CalendarDays size={17}/></div>
                      <div><b>Schedule trigger</b><small>{activeSchedulesCount} active database trigger(s)</small></div>
                      <span className="mini-check">✓</span>
                    </div>
                    <div className="flow-connector"/>
                    <div className="flow-node">
                      <div className="flow-icon blue"><WandSparkles size={17}/></div>
                      <div><b>AI content generation</b><small>Gemini & AI Agent orchestration</small></div>
                      <span className="mini-check">✓</span>
                    </div>
                    <div className="flow-connector"/>
                    <div className="flow-node">
                      <div className="flow-icon orange"><Send size={17}/></div>
                      <div><b>LinkedIn publishing</b><small>Configured per schedule in database</small></div>
                      <span className="mini-check">✓</span>
                    </div>
                  </div>
                  <div className="workflow-footer">
                    <span><span className="status-dot online"/> Workflow configured in n8n</span>
                    <button className="text-button">View setup ↗</button>
                  </div>
                </div>
              </section>

              {/* PERSISTENT SCHEDULE MANAGER */}
              <ScheduleManager
                schedules={schedules}
                loading={schedulesLoading}
                onRefresh={loadSchedules}
              />

              <section className="panel posts-panel">
                <div className="posts-header">
                  <div>
                    <div className="eyebrow">CONTENT LIBRARY</div>
                    <h2>Recent posts</h2>
                  </div>
                  <button className="outline">View all posts ↗</button>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>POST</th>
                        <th>DATE</th>
                        <th>STATUS</th>
                        <th>REACH</th>
                        <th/>
                      </tr>
                    </thead>
                    <tbody>
                      {recentPosts.map((post) => (
                        <tr key={post.title}>
                          <td><b>{post.title}</b><small>LinkedIn · Text + image</small></td>
                          <td>{post.date}</td>
                          <td><span className={`pill ${post.tone}`}>{post.status}</span></td>
                          <td>{post.reach}</td>
                          <td><button className="dots">···</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
          <footer>LinkedIn AI Studio <span>·</span> Open-source content automation workspace <span className="api-state">API: {health}</span></footer>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div style={{ display: "grid", placeItems: "center", minHeight: "100vh", background: "#0b1020", color: "#8d83dd", font: "14px Manrope" }}>
        Restoring workspace session...
      </div>
    );
  }

  return (
    <>
      <Dashboard />
      {!user && <AuthModal />}
    </>
  );
}
