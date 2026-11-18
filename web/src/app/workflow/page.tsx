import type { Metadata } from "next";
import WorkflowWorkspace from "@/components/workflow/WorkflowWorkspace";

export const metadata: Metadata = {
  title: "Agent Workflow",
  description: "Live and replayable view of the two agents, their tools and every recorded decision.",
};

export default function WorkflowPage() {
  return <WorkflowWorkspace />;
}
