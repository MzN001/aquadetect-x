import {
  Activity,
  BadgeCheck,
  Box,
  Crosshair,
  FlaskConical,
  Route,
  Scale,
  ScanSearch,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  UserCheck,
  type LucideIcon,
} from "lucide-react";

/** One icon per step of the pipeline, shared by the diagram and the details panel. */
export const NODE_ICON: Record<string, LucideIcon> = {
  sensor_monitoring: Activity,
  anomaly_detection: TriangleAlert,
  investigation_agent: ScanSearch,
  hypothesis_simulator: FlaskConical,
  evidence_selection: Crosshair,
  response_agent: Route,
  intervention_simulator: SlidersHorizontal,
  optimizer: Scale,
  safety_validation: ShieldCheck,
  human_approval: UserCheck,
  twin_execution: Box,
  verification: BadgeCheck,
};
