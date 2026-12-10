import type { Metadata } from "next";
import { IBM_Plex_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "batchpilot | Async GenAI Batch Orchestrator & SLA Spillover Studio",
  description:
    "Simulate 50%-off multi-provider LLM batch queues, SLA fast-lane spillover with AIMD 429 control, enterprise FinOps ROI, and deterministic partial-JSON AST repair.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${ibmPlexSans.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-[100dvh] bg-[#090E1A] text-[#F8FAFC] antialiased">
        {children}
      </body>
    </html>
  );
}
