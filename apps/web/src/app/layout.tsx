import type { Metadata } from "next";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/jetbrains-mono/700.css";
import "./globals.css";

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
    <html lang="en">
      <body className="min-h-[100dvh] bg-[#090E1A] text-[#F8FAFC] antialiased">
        {children}
      </body>
    </html>
  );
}
