"use client";

import React, { useMemo, useState } from "react";
import { estimateBlendedCost, listAllModels } from "@batchpilot/providers";
import { IconDownload } from "@tabler/icons-react";

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function RoiCalculatorView() {
  const [monthlyItems, setMonthlyItems] = useState<number>(500_000);
  const [avgInputTokens, setAvgInputTokens] = useState<number>(550);
  const [avgOutputTokens, setAvgOutputTokens] = useState<number>(180);
  const [dedupRatePct, setDedupRatePct] = useState<number>(18);
  const [spilloverRatePct, setSpilloverRatePct] = useState<number>(8);

  const models = useMemo(() => listAllModels(), []);

  const rows = useMemo(() => {
    return models.map((model) => {
      const est = estimateBlendedCost({
        totalItems: monthlyItems,
        avgInputTokens,
        avgOutputTokens,
        dedupHitRatio: dedupRatePct / 100,
        spilloverRatio: spilloverRatePct / 100,
        model,
      });
      return {
        model,
        est,
        annualSavingsUsd: est.savingsVsSyncUsd * 12,
        costPer1kItems: (est.batchpilotCostUsd / Math.max(1, monthlyItems)) * 1000,
      };
    });
  }, [models, monthlyItems, avgInputTokens, avgOutputTokens, dedupRatePct, spilloverRatePct]);

  const exportCsv = () => {
    const header =
      "provider,model,monthly_items,sync_usd,naive_batch_usd,batchpilot_usd,monthly_savings_usd,annual_savings_usd,savings_pct";
    const lines = rows.map((r) =>
      [
        r.model.provider,
        r.model.id,
        monthlyItems,
        r.est.naiveSyncCostUsd.toFixed(2),
        r.est.naiveBatchCostUsd.toFixed(2),
        r.est.batchpilotCostUsd.toFixed(2),
        r.est.savingsVsSyncUsd.toFixed(2),
        r.annualSavingsUsd.toFixed(2),
        r.est.savingsVsSyncPct.toFixed(2),
      ].join(",")
    );
    triggerDownload("batchpilot-finops-roi.csv", [header, ...lines].join("\n"), "text/csv");
  };

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-[#25324A] bg-[#111827] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            Enterprise FinOps ROI Modeler
          </h2>
          <button
            type="button"
            onClick={exportCsv}
            className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#22C55E] px-3 py-1.5 text-xs font-semibold text-[#052E16] transition hover:bg-[#4ADE80]"
          >
            <IconDownload size={14} stroke={2} aria-hidden="true" />
            <span>Export FinOps CSV</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="roi-items" className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
              Monthly Items
            </label>
            <input
              id="roi-items"
              type="number"
              min={1000}
              max={50_000_000}
              step={10_000}
              value={monthlyItems}
              onChange={(e) => setMonthlyItems(Math.max(1000, Number(e.target.value) || 1000))}
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 font-mono text-sm tabular-nums text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="roi-in-tok" className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
              Avg Input Tokens
            </label>
            <input
              id="roi-in-tok"
              type="number"
              min={20}
              max={32_000}
              step={50}
              value={avgInputTokens}
              onChange={(e) => setAvgInputTokens(Math.max(20, Number(e.target.value) || 20))}
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 font-mono text-sm tabular-nums text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="roi-out-tok" className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
              Avg Output Tokens
            </label>
            <input
              id="roi-out-tok"
              type="number"
              min={10}
              max={8_000}
              step={20}
              value={avgOutputTokens}
              onChange={(e) => setAvgOutputTokens(Math.max(10, Number(e.target.value) || 10))}
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 font-mono text-sm tabular-nums text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1.5 flex justify-between text-xs">
              <label htmlFor="roi-dedup" className="font-medium text-[#CBD5E1]">
                Dedup Hit Rate
              </label>
              <span className="font-mono tabular-nums text-[#38BDF8]">{dedupRatePct}%</span>
            </div>
            <input
              id="roi-dedup"
              type="range"
              min={0}
              max={60}
              step={1}
              value={dedupRatePct}
              onChange={(e) => setDedupRatePct(Number(e.target.value))}
              className="mt-2 w-full accent-[#38BDF8]"
            />
          </div>

          <div>
            <div className="mb-1.5 flex justify-between text-xs">
              <label htmlFor="roi-spill" className="font-medium text-[#CBD5E1]">
                SLA Spillover Ratio
              </label>
              <span className="font-mono tabular-nums text-[#FCD34D]">{spilloverRatePct}%</span>
            </div>
            <input
              id="roi-spill"
              type="range"
              min={0}
              max={40}
              step={1}
              value={spilloverRatePct}
              onChange={(e) => setSpilloverRatePct(Number(e.target.value))}
              className="mt-2 w-full accent-[#F59E0B]"
            />
          </div>
        </div>
      </section>

      {/* Cross-Provider Cost Matrix */}
      <section className="rounded-lg border border-[#25324A] bg-[#111827] p-5">
        <h3 className="mb-4 text-sm font-semibold text-[#F8FAFC]">
          Cross-Provider Monthly & Annual Cost Matrix
        </h3>

        <div className="overflow-x-auto rounded-md border border-[#25324A]">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="bg-[#0B1220] text-[#94A3B8]">
              <tr>
                <th className="px-4 py-3 font-medium">Provider</th>
                <th className="px-4 py-3 font-medium">Model</th>
                <th className="px-4 py-3 text-right font-medium">Sync API / mo</th>
                <th className="px-4 py-3 text-right font-medium">Naive Batch / mo</th>
                <th className="px-4 py-3 text-right font-medium">batchpilot / mo</th>
                <th className="px-4 py-3 text-right font-medium">Annual Savings</th>
                <th className="px-4 py-3 text-right font-medium">Net Reduction</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
              {rows.map(({ model, est, annualSavingsUsd, costPer1kItems }) => (
                <tr key={`${model.provider}-${model.id}`} className="bg-[#111827] hover:bg-[#161F31]">
                  <td className="px-4 py-3 uppercase text-[#94A3B8]">{model.provider}</td>
                  <td className="px-4 py-3 font-sans font-medium text-[#F8FAFC]">
                    {model.label}
                    <span className="ml-2 font-mono text-[11px] text-[#94A3B8]">
                      (${costPer1kItems.toFixed(3)}/1k)
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right text-[#CBD5E1]">
                    ${est.naiveSyncCostUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                  <td className="px-4 py-3 text-right text-[#94A3B8]">
                    ${est.naiveBatchCostUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-[#4ADE80]">
                    ${est.batchpilotCostUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-[#38BDF8]">
                    ${annualSavingsUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                  <td className="px-4 py-3 text-right text-[#4ADE80]">
                    -{est.savingsVsSyncPct.toFixed(1)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
