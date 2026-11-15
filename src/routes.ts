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
    route("chat", "routes/chat.tsx"),
    route("workflows", "routes/workflows-list.tsx"),
    route("workflows/:workflowId", "routes/workflow-editor.tsx"),
    route("inbox", "routes/inbox.tsx"),
    route("browser", "routes/browser-tab.tsx"),
    route("*", "routes/not-found.tsx"),
  ]),
] satisfies RouteConfig;
