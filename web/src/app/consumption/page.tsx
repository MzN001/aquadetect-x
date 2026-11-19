import type { Metadata } from "next";
import ConsumptionWorkspace from "@/components/consumption/ConsumptionWorkspace";

export const metadata: Metadata = {
  title: "Consumption",
  description: "Water use hour by hour, by riser, floor and use, with what it costs in energy, money and CO₂ in Abu Dhabi.",
};

export default function ConsumptionPage() {
  return <ConsumptionWorkspace />;
}
