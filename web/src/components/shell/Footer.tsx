import { Wordmark } from "./Nav";

const TEAM = ["Fuad", "Zubair", "Abdul Ahad", "Sadiq", "Farooq"];

export function Footer() {
  return (
    <footer className="border-t border-line bg-gradient-to-b from-bg to-brand-50/60 text-fg">
      <div className="mx-auto grid max-w-[1680px] gap-12 px-5 py-16 md:grid-cols-12 md:px-8 md:py-20">
        <div className="md:col-span-4">
          <Wordmark />
          <p className="mt-3 text-[15px] font-medium text-[#0a1c38]">The Invisible, Made Visible.</p>
          <p className="mt-2 max-w-[30ch] text-sm leading-relaxed text-fg-2">
            Autonomous water infrastructure intelligence.
          </p>
        </div>

        <div className="md:col-span-4">
          <p className="eyebrow">Team MAZE</p>
          <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[15px]">
            {TEAM.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          <p className="mt-5 text-sm text-fg-2">
            Academic supervisor <span className="text-fg">Zaid Hadya</span>
          </p>
        </div>

        <div className="md:col-span-4">
          <p className="eyebrow">Built for</p>
          <p className="mt-4 max-w-[34ch] text-[15px] leading-snug">
            Liwa University hackathon, AI Solutions for Energy Optimization Towards Smart Campuses
          </p>
        </div>
      </div>

      <div className="border-t border-line">
        <div className="mx-auto flex max-w-[1680px] flex-col gap-2 px-5 py-6 text-xs leading-relaxed text-fg-2 md:flex-row md:items-center md:justify-between md:px-8">
          <p>Simulated hydraulic network — not actual campus engineering drawings. All readings are simulated.</p>
          <p>
            Map data ©{" "}
            <a className="underline underline-offset-2 hover:text-fg" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
              OpenStreetMap
            </a>{" "}
            contributors · Tiles by{" "}
            <a className="underline underline-offset-2 hover:text-fg" href="https://openfreemap.org" target="_blank" rel="noreferrer">
              OpenFreeMap
            </a>
          </p>
        </div>
      </div>
    </footer>
  );
}
