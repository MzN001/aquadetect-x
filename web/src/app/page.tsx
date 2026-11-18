import { Hero } from "@/components/landing/Hero";
import { Agents, FinalCta, HowItWorks, Problem, Solution } from "@/components/landing/Sections";
import { Footer } from "@/components/shell/Footer";
import building from "../../public/data/building.json";
import network from "../../public/data/network.json";

export default function Home() {
  const c = network.meta.counts;
  return (
    <>
      <Hero
        facts={{
          pipes: c.pipes,
          points: c.sensors,
          valves: c.valves,
          lat: building.geo.official_pin.lat,
          lon: building.geo.official_pin.lon,
        }}
      />
      <Problem />
      <Solution counts={{ pipes: c.pipes, valves: c.valves, points: c.sensors, telemetry: c.telemetry_sensors }} />
      <HowItWorks />
      <Agents />
      <FinalCta />
      <Footer />
    </>
  );
}
