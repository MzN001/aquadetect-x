import type { Metadata } from "next";
import WorkflowWorkspace from "@/components/workflow/WorkflowWorkspace";

export const metadata: Metadata = {
  title: "Agent Workflow",
  description: "How an incident runs: the detector raises the alarm, two agents find the leak and plan the fix, the safety rules check it and you decide.",
};

export default function WorkflowPage() {
  return <WorkflowWorkspace />;
}
