import type { Metadata } from "next";
import ResultsView from "@/components/results/ResultsView";
import { Footer } from "@/components/shell/Footer";

export const metadata: Metadata = {
  title: "Results",
  description: "Investigation outcome, intervention comparison, water and pumping-energy impact, and the benchmark against conventional methods.",
};

export default function ResultsPage() {
  return (
    <>
      <ResultsView />
      <Footer />
    </>
  );
}
