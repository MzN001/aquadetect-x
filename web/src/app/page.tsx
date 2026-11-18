import { Hero } from "@/components/landing/Hero";
import { Agents, FinalCta, HowItWorks, Problem, Solution } from "@/components/landing/Sections";
import { Footer } from "@/components/shell/Footer";
import building from "../../public/data/building.json";
import network from "../../public/data/network.json";

export default function Home() {
  const c = network.meta.counts;
  // only isolation valves can be opened or closed; pressure-reducing valves hold a setting
  const isolation = network.valves.filter((v) => v.type === "isolation").length;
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
      <Solution counts={{ pipes: c.pipes, valves: isolation, points: c.sensors, telemetry: c.telemetry_sensors }} />
      <HowItWorks />
      <Agents />
      <FinalCta />
      <Footer />
    </>
  );
}
