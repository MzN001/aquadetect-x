import type { Metadata, Viewport } from "next";
import { Geist_Mono, Instrument_Sans } from "next/font/google";
import { LiveConnection, Nav } from "@/components/shell/Nav";
import "./globals.css";

const display = Instrument_Sans({
  variable: "--font-display",
  subsets: ["latin"],
  display: "swap",
});

const data = Geist_Mono({
  variable: "--font-data",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "AquaDetect X — Autonomous Water Infrastructure Intelligence",
    template: "%s · AquaDetect X",
  },
  description:
    "Autonomous AI investigation and digital twin intelligence for smarter water infrastructure. A physics-driven twin of the Liwa University Abu Dhabi campus by Team MAZE.",
};

export const viewport: Viewport = {
  themeColor: "#f4f0e8",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${data.variable} h-full antialiased`}>
      <body className="min-h-full">
        <LiveConnection />
        <Nav />
        <main id="main" tabIndex={-1} className="outline-none">
          {children}
        </main>
      </body>
    </html>
  );
}
