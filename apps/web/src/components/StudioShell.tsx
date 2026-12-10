"use client";

import React, { useState } from "react";
import {
  IconActivity,
  IconApi,
  IconBolt,
  IconBrandGithub,
  IconCalculator,
  IconCheck,
  IconCode,
  IconCopy,
  IconFileCode,
  IconLayersSubtract,
  IconX,
} from "@tabler/icons-react";
import { CompilerView } from "./CompilerView";
import { LiveRunnerView } from "./LiveRunnerView";
import { RepairLabView } from "./RepairLabView";
import { RoiCalculatorView } from "./RoiCalculatorView";
import { SimulatorView } from "./SimulatorView";

type StudioTab = "simulator" | "repair" | "roi" | "compiler" | "live";

const TABS: Array<{
  id: StudioTab;
  label: string;
  shortLabel: string;
  icon: typeof IconActivity;
}> = [
  { id: "simulator", label: "SLA Queue Simulator", shortLabel: "SLA Queue", icon: IconActivity },
  { id: "repair", label: "AST Repair Lab", shortLabel: "AST Repair", icon: IconCode },
  { id: "roi", label: "FinOps ROI", shortLabel: "FinOps ROI", icon: IconCalculator },
  { id: "compiler", label: "JSONL & n8n Compiler", shortLabel: "JSONL Compiler", icon: IconFileCode },
  { id: "live", label: "BYOK Live Runner", shortLabel: "Live BYOK", icon: IconBolt },
];

const QUICKSTART_SNIPPETS = [
  {
    id: "curl-repair-batch",
    label: "Repair Batch JSONL via HTTP API",
    code: `curl -X POST https://batchpilot-alpha.vercel.app/api/repair-batch \\
  -H "Content-Type: application/json" \\
  -d '{"providerFormat":"auto","content":"{\\"custom_id\\":\\"1\\",\\"raw\\":\\"\`\`\`json\\\\n{\\\\\\"id\\\\\\":\\\\\\"1\\\\\\",\\\\\\"score\\\\\\":\\\\\\"0.95\\\\\\",\\\\n\`\`\`\\"}","jsonSchema":{"type":"object","required":["id","score"],"properties":{"id":{"type":"string"},"score":{"type":"number"}}}}'`,
  },
  {
    id: "curl-simulate",
    label: "Simulate 100k SLA Spillover via HTTP API",
    code: `curl -X POST https://batchpilot-alpha.vercel.app/api/simulate \\
  -H "Content-Type: application/json" \\
  -d '{"provider":"openai","model":"gpt-4o-mini","totalItems":100000,"duplicateRate":0.2,"avgInputTokens":480,"avgOutputTokens":160,"slaHours":24,"stallAtHour":18,"stragglerRatio":0.3,"rateLimit429Probability":0.14}'`,
  },
  {
    id: "cli-commands",
    label: "CLI Plan, Run, Watch & Benchmark",
    code: `node apps/cli/dist/index.js plan --input examples/support-tickets.csv --provider openai --model gpt-4o-mini
node apps/cli/dist/index.js run --input examples/support-tickets.csv --simulate --stall-hour 18 --ledger .batchpilot/job-01.json
node apps/cli/dist/index.js watch --ledger .batchpilot/job-01.json --input examples/support-tickets.csv --simulate
node apps/cli/dist/index.js bench-repair --count 10000`,
  },
];

export function StudioShell() {
  const [activeTab, setActiveTab] = useState<StudioTab>("simulator");
  const [docsOpen, setDocsOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copySnippet = async (id: string, code: string) => {
    await navigator.clipboard.writeText(code);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  return (
    <div className="min-h-[100dvh] bg-[#090E1A] text-[#F8FAFC]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-[#22C55E] focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-[#052E16]"
      >
        Skip to main content
      </a>
      <header className="border-b border-[#1E293B] bg-[#0D1424]">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]">
              <IconLayersSubtract size={20} stroke={1.75} aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-[#F8FAFC] sm:text-lg">
                batchpilot
              </h1>
              <p className="text-xs text-[#94A3B8]">
                Async GenAI Batch Orchestrator &amp; SLA Spillover Studio
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDocsOpen((v) => !v)}
              aria-expanded={docsOpen}
              className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#2C3B59] bg-[#111827] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#22C55E] hover:text-[#F8FAFC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22C55E]"
            >
              <IconApi size={15} stroke={1.75} aria-hidden="true" />
              <span>API &amp; CLI</span>
            </button>
            <a
              href="https://github.com/alexandrmotologa/batchpilot"
              target="_blank"
              rel="noreferrer"
              className="nowrap-control inline-flex items-center gap-1.5 rounded-md border border-[#2C3B59] bg-[#111827] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#22C55E] hover:text-[#F8FAFC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22C55E]"
            >
              <IconBrandGithub size={15} stroke={1.75} aria-hidden="true" />
              <span>GitHub</span>
            </a>
          </div>
        </div>

        {/* Collapsible API & CLI Quickstart Panel */}
        {docsOpen && (
          <div className="border-t border-[#1E293B] bg-[#0B1220]">
            <div className="mx-auto max-w-7xl space-y-3 px-4 py-4 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">
                    REST API &amp; CLI Quickstart
                  </h2>
                  <a
                    href="/api/openapi.json"
                    target="_blank"
                    rel="noreferrer"
                    className="nowrap-control rounded border border-[#2C3B59] bg-[#111827] px-2.5 py-1 font-mono text-[11px] text-[#38BDF8] hover:border-[#22C55E]"
                  >
                    OpenAPI 3.1 JSON
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => setDocsOpen(false)}
                  className="nowrap-control inline-flex cursor-pointer items-center gap-1 rounded border border-[#2C3B59] bg-[#111827] px-2.5 py-1 text-xs text-[#CBD5E1] hover:border-[#22C55E]"
                >
                  <IconX size={13} stroke={1.75} aria-hidden="true" />
                  <span>Close</span>
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                {QUICKSTART_SNIPPETS.map((snip) => (
                  <div
                    key={snip.id}
                    className="flex flex-col justify-between rounded-md border border-[#25324A] bg-[#111827] p-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#CBD5E1]">{snip.label}</span>
                      <button
                        type="button"
                        onClick={() => copySnippet(snip.id, snip.code)}
                        className="nowrap-control inline-flex cursor-pointer items-center gap-1 rounded border border-[#2C3B59] bg-[#0B1220] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-[#22C55E]"
                      >
                        {copiedId === snip.id ? (
                          <IconCheck size={12} stroke={2} className="text-[#4ADE80]" aria-hidden="true" />
                        ) : (
                          <IconCopy size={12} stroke={1.75} aria-hidden="true" />
                        )}
                        <span>{copiedId === snip.id ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                    <pre className="max-h-32 overflow-auto rounded bg-[#0B1220] p-2 font-mono text-[11px] text-[#4ADE80]">
                      {snip.code}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Navigation Tab Bar */}
        <nav
          aria-label="Workspace modules"
          className="mx-auto max-w-7xl border-t border-[#1E293B]/80 px-4 sm:px-6"
        >
          <div
            role="tablist"
            aria-label="batchpilot tools"
            className="flex gap-1.5 overflow-x-auto py-2"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`nowrap-control inline-flex cursor-pointer items-center gap-2 rounded-md border px-3.5 py-2 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22C55E] ${
                    selected
                      ? "border-[#22C55E]/50 bg-[#22C55E]/15 text-[#4ADE80]"
                      : "border-transparent bg-transparent text-[#94A3B8] hover:border-[#25324A] hover:bg-[#111827] hover:text-[#F8FAFC]"
                  }`}
                >
                  <Icon size={15} stroke={1.75} aria-hidden="true" />
                  <span className="hidden sm:inline">{tab.label}</span>
                  <span className="sm:hidden">{tab.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <main id="main-content" className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {activeTab === "simulator" && <SimulatorView />}
        {activeTab === "repair" && <RepairLabView />}
        {activeTab === "roi" && <RoiCalculatorView />}
        {activeTab === "compiler" && <CompilerView />}
        {activeTab === "live" && <LiveRunnerView />}
      </main>
    </div>
  );
}
