import type { Metadata } from "next";
import TwinWorkspace from "@/components/twin/TwinWorkspace";

export const metadata: Metadata = {
  title: "Digital Twin",
  description: "The Liwa University Abu Dhabi campus as a hydraulic digital twin: real location, simulated water network.",
};

export default function TwinPage() {
  return <TwinWorkspace />;
}
