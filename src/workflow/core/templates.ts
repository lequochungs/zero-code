export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  category: "AI" | "Linear" | "GitHub" | "CI/CD" | "Audit";
  badge: string;
  nodesSummary: string[];
  toml: string;
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: "tech-news-digest",
    name: "Live Tech News Fetch & LLM Synthesis",
    category: "AI",
    badge: "LIVE RSS",
    description:
      "Tự động kéo tin tức thời gian thực từ BBC Technology RSS feed qua node Code, rồi đưa vào 1 LLM (gpt-4o-mini) để dịch sang tiếng Việt và tổng hợp 3 tin quan trọng nhất.",
    nodesSummary: [
      "Manual Trigger",
      "Code (Fetch BBC RSS)",
      "LLM (Synthesize 3 News)",
      "End",
    ],
    toml: 'schema = "zero-code/workflow@1"\nid = "tech-news-digest"\nname = "Live Tech News Fetch & LLM Synthesis"\nenabled = true\n\n[[nodes]]\nid = "trigger"\ntype = "trigger"\nconnector = "manual"\nevent = "run.manual"\n\n[nodes.ui]\nx = 80\ny = 160\n\n[[nodes]]\nid = "fetch_live_rss"\ntype = "code"\nlanguage = "javascript"\ncode = "const res = await fetch(\\"https://feeds.bbci.co.uk/news/technology/rss.xml\\");\\nconst xml = await res.text();\\nconst articles = [];\\nconst titleParts = xml.split(\\"<title>\\");\\nconst descParts = xml.split(\\"<description>\\");\\nfor (let i = 2; i < Math.min(titleParts.length, 6); i++) {\\n  const t = titleParts[i].split(\\"</title>\\")[0].replace(\\"<![CDATA[\\", \\"\\").replace(\\"]]>\\", \\"\\").trim();\\n  const d = (descParts[i] || \\"\\").split(\\"</description>\\")[0].replace(\\"<![CDATA[\\", \\"\\").replace(\\"]]>\\", \\"\\").trim();\\n  if (t) articles.push({ title: t, snippet: d });\\n}\\nconst NL = String.fromCharCode(10);\\nconst formattedNews = articles.map(function(a, i) {\\n  return (i + 1) + \\". \\" + a.title + NL + \\"   \\" + a.snippet;\\n}).join(NL + NL);\\nreturn {\\n  source: \\"BBC Technology Live RSS\\",\\n  fetched_count: articles.length,\\n  raw_news_text: formattedNews,\\n};"\n\n[nodes.ui]\nx = 380\ny = 160\n\n[[nodes]]\nid = "llm_summary"\ntype = "llm"\nprovider = "openai"\nmodel = "gpt-4o-mini"\nprompt = "Dưới đây là các tin tức công nghệ trực tiếp vừa cào từ BBC Technology:\\n{{ nodes.fetch_live_rss.output.raw_news_text }}\\n\\nHãy dịch sang tiếng Việt và tổng hợp thành 3 điểm tin quan trọng nhất, kèm nhận định ngắn về xu hướng công nghệ."\nsystem_prompt = "Bạn là biên tập viên tin tức công nghệ cao cấp, tóm tắt chính xác, sâu sắc và dễ hiểu."\n\n[nodes.ui]\nx = 680\ny = 160\n\n[[nodes]]\nid = "end_node"\ntype = "end"\nstatus = "success"\n\n[nodes.ui]\nx = 980\ny = 160\n\n[[edges]]\nfrom = "trigger"\nto = "fetch_live_rss"\n\n[[edges]]\nfrom = "fetch_live_rss"\nto = "llm_summary"\n\n[[edges]]\nfrom = "llm_summary"\nto = "end_node"\n',
  },

  {
    id: "ci-failure-auto-heal",
    name: "CI Failure Auto-Heal → Inbox Gate",
    category: "CI/CD",
    badge: "AUTOMATION",
    description:
      "When a CI check suite fails on GitHub, Codex diagnoses test failure logs, generates an auto-heal fix branch, and pauses at an Inbox approval gate before opening the pull request.",
    nodesSummary: [
      "GitHub (check_suite)",
      "Condition (if failed)",
      "Codex Agent",
      "Inbox Approval Gate",
      "GitHub (PR.create)",
    ],
    toml: `schema = "zero-code/workflow@1"
id = "ci-failure-auto-heal"
name = "CI Failure Auto-Heal → Inbox Gate"
enabled = true

[item]
key = "ci:{{ trigger.data.check_suite.id }}"
concurrency = "cancel_previous"

[limits]
max_run_minutes = 45
max_loops = 3

[[nodes]]
id = "trigger"
type = "trigger"
connector = "github"
event = "check_suite.completed"
  [nodes.ui]
  x = 80
  y = 160

[[nodes]]
id = "is_failure"
type = "condition"
expr = "trigger.data.check_suite.conclusion = 'failure'"
  [nodes.ui]
  x = 380
  y = 160

[[nodes]]
id = "diagnose_agent"
type = "agent"
provider = "codex"
workspace = "worktree"
prompt = "The CI check suite failed for branch {{ trigger.data.check_suite.head_branch }}. Inspect git diff and test logs, diagnose root cause and provide patch."
  [nodes.ui]
  x = 680
  y = 160

[[nodes]]
id = "approve_heal"
type = "gate"
channel = "inbox"
prompt = "Approve auto-heal PR for failed CI on {{ trigger.data.check_suite.head_branch }}?"
  [nodes.ui]
  x = 980
  y = 160

[[nodes]]
id = "open_fix_pr"
type = "action"
connector = "github"
action = "pull_request.create"
  [nodes.with]
  repo = "{{ trigger.data.repository.full_name }}"
  head = "{{ nodes.diagnose_agent.output.branch }}"
  base = "{{ trigger.data.check_suite.head_branch }}"
  title = "Auto-heal: Fix CI for {{ trigger.data.check_suite.head_branch }}"
  body = "{{ nodes.diagnose_agent.output.summary }}"
  [nodes.ui]
  x = 1280
  y = 160

[[edges]]
from = "trigger"
to = "is_failure"

[[edges]]
from = "is_failure"
to = "diagnose_agent"
when = "true"

[[edges]]
from = "diagnose_agent"
to = "approve_heal"

[[edges]]
from = "approve_heal"
to = "open_fix_pr"
`,
  },
];
