"use client";

import React, { useState } from "react";
import {
  IconActivity,
  IconBrandGithub,
  IconCalculator,
  IconCode,
  IconFileCode,
  IconLayersSubtract,
} from "@tabler/icons-react";
import { CompilerView } from "./CompilerView";
import { RepairLabView } from "./RepairLabView";
import { RoiCalculatorView } from "./RoiCalculatorView";
import { SimulatorView } from "./SimulatorView";

type StudioTab = "simulator" | "repair" | "roi" | "compiler";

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
];

export function StudioShell() {
  const [activeTab, setActiveTab] = useState<StudioTab>("simulator");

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
      </main>
    </div>
  );
}
