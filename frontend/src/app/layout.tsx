import type { Metadata } from "next";
import { Geist, IBM_Plex_Mono, Instrument_Serif } from "next/font/google";
import "lenis/dist/lenis.css";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { MotionSystemProvider } from "@/components/MotionSystem";

const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist",
  display: "swap",
});

const ibmMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ibm-mono",
  display: "swap",
});

const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: ["400"],
  style: ["normal", "italic"],
  variable: "--font-instrument-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: "MarketMind — Evidence-Backed Marketing Intelligence",
  description:
    "Turn campaign performance into clear, evidence-backed budget decisions across creatives, markets, and hard client limits.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geist.variable} ${ibmMono.variable} ${instrumentSerif.variable}`}
    >
      <body className="min-h-screen antialiased">
        <a href="#main-content" className="skip-link rounded-md">
          Skip to main content
        </a>
        <ThemeProvider>
          <MotionSystemProvider>{children}</MotionSystemProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
