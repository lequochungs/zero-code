import {
  type RouteConfig,
  index,
  layout,
  route,
} from "@react-router/dev/routes";

export default [
  route("login", "routes/login.tsx"),
  layout("routes/root-layout.tsx", [
    index("routes/index-home.tsx"),
    route("settings/providers", "routes/providers.tsx"),
    route("chat", "routes/chat.tsx"),
    route("workflows", "routes/workflows-list.tsx"),
    route("workflows/:workflowId", "routes/workflow-editor.tsx"),
    route("monitor", "routes/monitor.tsx", { id: "monitor" }),
    route("monitor/:runId", "routes/monitor.tsx", {
      id: "monitor-run",
    }),
    route("*", "routes/not-found.tsx"),
  ]),
] satisfies RouteConfig;
