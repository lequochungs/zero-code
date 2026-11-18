import { useParams } from "react-router";
import { RunMonitorPage } from "#/components/features/workflow/monitor/RunMonitorPage";

export default function MonitorRoute() {
  const { runId } = useParams<{ runId?: string }>();
  return <RunMonitorPage initialRunId={runId ?? null} />;
}
