import { useEffect, useState } from "react";
import {
  Activity, CalendarDays, ChartNoAxesCombined, ChevronDown, CircleHelp,
  FileText, Image, LayoutDashboard, Menu, Plus, Search, Send, Settings,
  Sparkles, WandSparkles, Workflow, Zap
} from "lucide-react";

type Health = "checking" | "online" | "offline";
type PublishingMode = "AUTO_PUBLISH" | "REQUIRE_APPROVAL";

const recentPosts = [
  { title: "Your portfolio is not a collection of certificates", date: "Today · 9:30 AM", status: "Draft", tone: "draft", reach: "—" },
  { title: "Five ways to make your first internship count", date: "Yesterday · 4:00 PM", status: "Published", tone: "published", reach: "1.2k" },
  { title: "What recruiters actually learn from GitHub", date: "Nov 26 · 6:00 PM", status: "Scheduled", tone: "scheduled", reach: "—" }
];

function App() {
  const [health, setHealth] = useState<Health>("checking");
  const [topic, setTopic] = useState("");
  const [generating, setGenerating] = useState(false);
  const [message, setMessage] = useState("");
  const [publishingMode, setPublishingMode] = useState<PublishingMode>("REQUIRE_APPROVAL");
  const [scheduleName, setScheduleName] = useState("Weekday career posts");
  const [scheduleTime, setScheduleTime] = useState("09:00");

  useEffect(() => {
    fetch("/api/health")
      .then((response) => {
        if (!response.ok) throw new Error("API unavailable");
        return response.json();
      })
      .then(() => setHealth("online"))
      .catch(() => setHealth("offline"));
  }, []);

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

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><WandSparkles size={19} /></div>
          <div><strong>LinkedIn AI</strong><span>STUDIO</span></div>
        </div>
        <div className="workspace"><div className="avatar">N</div><div><b>Personal workspace</b><small>Free workspace</small></div><ChevronDown size={15}/></div>
        <p className="nav-label">WORKSPACE</p>
        <nav>
          <a className="active"><LayoutDashboard size={17}/> Overview</a>
          <a><Sparkles size={17}/> AI Content Studio <span className="new">NEW</span></a>
          <a><FileText size={17}/> My Posts</a>
          <a><CalendarDays size={17}/> Content Calendar</a>
          <a><Image size={17}/> Media Library</a>
          <a><Workflow size={17}/> Automations</a>
          <a><ChartNoAxesCombined size={17}/> Analytics</a>
        </nav>
        <div className="sidebar-bottom">
          <div className="help"><CircleHelp size={17}/><div><b>Need a hand?</b><small>Read the documentation</small></div></div>
          <a><Settings size={17}/> Settings</a>
          <div className="user"><div className="avatar">N</div><div><b>Your workspace</b><small>Manage account</small></div><ChevronDown size={15}/></div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <button className="icon-button mobile-menu" aria-label="Open menu"><Menu size={19}/></button>
          <div className="crumb">Workspace <span>/</span> <b>Overview</b></div>
          <div className="top-actions"><div className="search"><Search size={15}/><span>Search anything...</span><kbd>⌘ K</kbd></div><button className="icon-button"><Activity size={18}/></button><button className="avatar top-avatar">N</button></div>
        </header>

        <div className="content">
          <section className="welcome">
            <div><div className="eyebrow"><span className="spark-dot"/> YOUR CONTENT COMMAND CENTER</div><h1>Make your next post <em>count.</em></h1><p>Plan smarter, create faster, and build a consistent LinkedIn presence with AI.</p></div>
            <button className="primary" onClick={() => document.getElementById("topic")?.focus()}><Plus size={17}/> Create a post</button>
          </section>

          <section className="stats">
            <div className="stat-card"><div className="stat-top"><span>Posts created</span><FileText size={17}/></div><strong>24</strong><small><span className="positive">↑ 12%</span> vs. last month</small><div className="sparkline"><i/><i/><i/><i/><i/><i/><i/><i/></div></div>
            <div className="stat-card"><div className="stat-top"><span>Published</span><Send size={17}/></div><strong>18</strong><small><span className="positive">↑ 8%</span> vs. last month</small><div className="barline"><i/><i/><i/><i/><i/><i/><i/><i/></div></div>
            <div className="stat-card"><div className="stat-top"><span>Scheduled</span><CalendarDays size={17}/></div><strong>6</strong><small>Next post in <b>4 hours</b></small><div className="schedule-dots"><i/><i/><i/><i/><i/><i/></div></div>
            <div className="stat-card"><div className="stat-top"><span>Automation status</span><Zap size={17}/></div><strong className="status-word"><span className={health === "online" ? "status-dot online" : "status-dot"}/>{health === "checking" ? "Checking" : health === "online" ? "Connected" : "Offline"}</strong><small>{health === "online" ? "API health check passed" : "Connect the local API server"}</small><div className="connection-line"/></div>
          </section>

          <section className="grid-main">
            <div className="panel composer">
              <div className="panel-heading"><div><div className="eyebrow">AI CONTENT STUDIO</div><h2>What do you want to talk about?</h2><p>Turn an idea into a LinkedIn-ready post.</p></div><div className="icon-orb"><Sparkles size={19}/></div></div>
              <label htmlFor="topic">YOUR TOPIC OR IDEA</label>
              <textarea id="topic" value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="e.g. Why building projects matters more than collecting certificates..."/>
              <div className="prompt-chips"><button onClick={() => setTopic("How students can build a strong GitHub portfolio")}>✦ Student career</button><button onClick={() => setTopic("Lessons from building an AI automation project")}>✦ Project lessons</button><button onClick={() => setTopic("Skills recruiters look for in fresh graduates")}>✦ Career insights</button></div>
              <div className="composer-footer"><span><span className="green-dot"/> AI provider setup required</span><button className="primary" onClick={generateDraft} disabled={generating}>{generating ? "Checking..." : "Generate post"} <Sparkles size={16}/></button></div>
              {message && <p className="notice">{message}</p>}
            </div>
            <div className="panel workflow-panel">
              <div className="panel-heading"><div><div className="eyebrow">AUTOMATION</div><h2>Your workflow</h2><p>Your n8n engine, connected to your workspace.</p></div><div className="n8n-mark">n8n</div></div>
              <div className="workflow-visual"><div className="flow-node"><div className="flow-icon purple"><CalendarDays size={17}/></div><div><b>Schedule trigger</b><small>Starts your workflow</small></div><span className="mini-check">✓</span></div><div className="flow-connector"/><div className="flow-node"><div className="flow-icon blue"><WandSparkles size={17}/></div><div><b>AI content generation</b><small>Copy, image & hashtags</small></div><span className="mini-check">✓</span></div><div className="flow-connector"/><div className="flow-node"><div className="flow-icon orange"><Send size={17}/></div><div><b>LinkedIn publishing</b><small>{publishingMode === "AUTO_PUBLISH" ? "Automatic publishing selected" : "Approval required per schedule"}</small></div><span className="mini-pending">○</span></div></div>
              <div className="workflow-footer"><span><span className="status-dot online"/> Workflow configured separately in n8n</span><button className="text-button">View setup ↗</button></div>
            </div>
          </section>

          <section className="panel schedule-panel">
            <div className="posts-header"><div><div className="eyebrow">PUBLISHING PREFERENCES</div><h2>Create a schedule</h2><p className="schedule-description">Choose what happens after each scheduled post is generated.</p></div><CalendarDays size={20}/></div>
            <div className="schedule-fields"><label>Schedule name<input value={scheduleName} onChange={(event) => setScheduleName(event.target.value)} /></label><label>Publish time<input type="time" value={scheduleTime} onChange={(event) => setScheduleTime(event.target.value)} /></label></div>
            <div className="mode-heading">AFTER CONTENT GENERATION</div>
            <div className="mode-options">
              <button className={`mode-option ${publishingMode === "AUTO_PUBLISH" ? "selected" : ""}`} onClick={() => setPublishingMode("AUTO_PUBLISH")}><span className="mode-icon auto"><Zap size={17}/></span><span><b>Publish automatically</b><small>Publish to LinkedIn when the scheduled content is ready.</small></span><span className="mode-radio">{publishingMode === "AUTO_PUBLISH" ? "●" : "○"}</span></button>
              <button className={`mode-option ${publishingMode === "REQUIRE_APPROVAL" ? "selected" : ""}`} onClick={() => setPublishingMode("REQUIRE_APPROVAL")}><span className="mode-icon approve"><Activity size={17}/></span><span><b>Ask me before publishing</b><small>Save as pending approval and notify you to review it first.</small></span><span className="mode-radio">{publishingMode === "REQUIRE_APPROVAL" ? "●" : "○"}</span></button>
            </div>
            <div className="schedule-actions"><span>Selected: <b>{publishingMode === "AUTO_PUBLISH" ? "Automatic publishing" : "Approval required"}</b></span><button className="primary" onClick={() => setMessage("Schedule preference is a UI preview. Backend schedule persistence is the next implementation step.")}>Save schedule settings <Plus size={15}/></button></div>
          </section>

          <section className="panel posts-panel">
            <div className="posts-header"><div><div className="eyebrow">CONTENT LIBRARY</div><h2>Recent posts</h2></div><button className="outline">View all posts ↗</button></div>
            <div className="table-wrap"><table><thead><tr><th>POST</th><th>DATE</th><th>STATUS</th><th>REACH</th><th/></tr></thead><tbody>{recentPosts.map((post) => <tr key={post.title}><td><b>{post.title}</b><small>LinkedIn · Text + image</small></td><td>{post.date}</td><td><span className={`pill ${post.tone}`}>{post.status}</span></td><td>{post.reach}</td><td><button className="dots">···</button></td></tr>)}</tbody></table></div>
          </section>
          <footer>LinkedIn AI Studio <span>·</span> Open-source content automation workspace <span className="api-state">API: {health}</span></footer>
        </div>
      </main>
    </div>
  );
}

export default App;
