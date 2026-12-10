"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { BatchProviderName } from "@batchpilot/core";
import { PROVIDER_CATALOG } from "@batchpilot/providers";
import {
  runScaledSlaSimulation,
  type ScaledSimulationParams,
  type ScaledSimulationResult,
} from "@batchpilot/scheduler";
import {
  IconActivity,
  IconAlertTriangle,
  IconCheck,
  IconPlayerPause,
  IconPlayerPlay,
  IconRefresh,
  IconServer,
} from "@tabler/icons-react";

const SCALE_PRESETS = [
  { label: "10k", value: 10_000 },
  { label: "50k", value: 50_000 },
  { label: "100k", value: 100_000 },
  { label: "250k", value: 250_000 },
  { label: "500k", value: 500_000 },
];

const SLA_OPTIONS = [2, 6, 12, 24];

export function SimulatorView() {
  const [params, setParams] = useState<ScaledSimulationParams>({
    provider: "openai",
    model: "gpt-4o-mini",
    totalItems: 100_000,
    duplicateRate: 0.22,
    avgInputTokens: 480,
    avgOutputTokens: 160,
    slaHours: 24,
    stallAtHour: 18,
    stragglerRatio: 0.3,
    rateLimit429Probability: 0.14,
    safetyFactorKappa: 0.15,
    corruptionRate: 0.025,
  });

  const [serverResult, setServerResult] = useState<ScaledSimulationResult | null>(null);
  const [serverChecking, setServerChecking] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [cursorIndex, setCursorIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);

  const localSim = useMemo(() => runScaledSlaSimulation(params), [params]);
  const sim = serverResult ?? localSim;

  // Reset playhead to end or animate from start when params change
  useEffect(() => {
    setServerResult(null);
    setCursorIndex(0);
    setIsPlaying(true);
  }, [params]);

  useEffect(() => {
    if (!isPlaying) return;
    if (cursorIndex >= sim.timeline.length - 1) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setInterval(() => {
      setCursorIndex((prev) => {
        if (prev >= sim.timeline.length - 1) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 35);
    return () => window.clearInterval(timer);
  }, [isPlaying, cursorIndex, sim.timeline.length]);

  const currentPoint =
    sim.timeline[Math.min(cursorIndex, Math.max(0, sim.timeline.length - 1))] ?? sim.timeline[0];

  const handleProviderChange = (provider: BatchProviderName) => {
    const firstModel = PROVIDER_CATALOG[provider].models[0];
    setParams((prev) => ({
      ...prev,
      provider,
      model: firstModel.id,
      customRpm: firstModel.defaultRpm,
      customTpm: firstModel.defaultTpm,
    }));
  };

  const handleModelChange = (modelId: string) => {
    const found = PROVIDER_CATALOG[params.provider].models.find((m) => m.id === modelId);
    setParams((prev) => ({
      ...prev,
      model: modelId,
      customRpm: found?.defaultRpm ?? prev.customRpm,
      customTpm: found?.defaultTpm ?? prev.customTpm,
    }));
  };

  const handleServerVerify = async () => {
    setServerChecking(true);
    setServerError(null);
    try {
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Simulation API failed");
      setServerResult(json as ScaledSimulationResult);
      setCursorIndex(json.timeline.length - 1);
      setIsPlaying(false);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "Network error");
    } finally {
      setServerChecking(false);
    }
  };

  const providerModels = PROVIDER_CATALOG[params.provider].models;

  // Build SVG polyline geometry for throughput and completion curves
  const chartW = 720;
  const chartH = 220;
  const padL = 48;
  const padR = 110;
  const padT = 18;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const maxIdx = Math.max(1, sim.timeline.length - 1);
  const visibleSlice = sim.timeline.slice(0, cursorIndex + 1);
  const maxRate = Math.max(1, sim.syncItemsPerSec * 1.05);

  const toX = (idx: number) => padL + (idx / maxIdx) * plotW;
  const toYCompletion = (count: number) =>
    padT + plotH - (Math.min(sim.uniqueItems, count) / Math.max(1, sim.uniqueItems)) * plotH;
  const toYRate = (rate: number) => padT + plotH - (Math.min(maxRate, rate) / maxRate) * plotH;

  const batchPath = visibleSlice
    .map((pt, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toYCompletion(pt.batchCompleted).toFixed(1)}`)
    .join(" ");

  const totalPath = visibleSlice
    .map(
      (pt, i) =>
        `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toYCompletion(pt.batchCompleted + pt.fastLaneCompleted).toFixed(1)}`
    )
    .join(" ");

  const aimdPath = visibleSlice
    .map((pt, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toYRate(pt.aimdRatePerSec).toFixed(1)}`)
    .join(" ");

  const spilloverIdx = sim.timeline.findIndex((t) => t.spilloverActive);
  const spilloverX = spilloverIdx >= 0 ? toX(spilloverIdx) : null;

  const totalDoneAtCursor =
    (currentPoint?.batchCompleted ?? 0) +
    (currentPoint?.fastLaneCompleted ?? 0) +
    (currentPoint?.dedupResolved ?? 0);
  const completionPct = Math.min(100, (totalDoneAtCursor / Math.max(1, params.totalItems)) * 100);

  return (
    <div className="space-y-6">
      {/* Control Panel + Summary KPI Strip */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section
          aria-label="Simulation Parameters"
          className="rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-4"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-[#F8FAFC]">Workload Parameters</h2>
            <button
              type="button"
              onClick={handleServerVerify}
              disabled={serverChecking}
              className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition hover:border-[#22C55E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22C55E] disabled:opacity-50"
            >
              <IconServer size={14} stroke={1.75} aria-hidden="true" />
              <span>{serverChecking ? "Running..." : "Verify via API"}</span>
            </button>
          </div>

          {serverError && (
            <div
              role="alert"
              className="mb-4 rounded-md border border-[#EF4444]/50 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]"
            >
              {serverError}
            </div>
          )}

          <div className="space-y-4">
            {/* Scale */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
                Workload Volume
              </span>
              <div className="grid grid-cols-5 gap-1.5">
                {SCALE_PRESETS.map((preset) => {
                  const active = params.totalItems === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setParams((p) => ({ ...p, totalItems: preset.value }))}
                      className={`nowrap-control cursor-pointer rounded-md border px-2 py-2 text-xs font-mono font-medium transition ${
                        active
                          ? "border-[#22C55E] bg-[#22C55E]/15 text-[#22C55E]"
                          : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1] hover:border-[#374A6D]"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Provider & Model */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="sim-provider"
                  className="mb-1.5 block text-xs font-medium text-[#CBD5E1]"
                >
                  Batch Provider
                </label>
                <select
                  id="sim-provider"
                  value={params.provider}
                  onChange={(e) => handleProviderChange(e.target.value as BatchProviderName)}
                  className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 text-sm text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
                >
                  <option value="openai">OpenAI Batch</option>
                  <option value="anthropic">Anthropic Batches</option>
                  <option value="gemini">Google Gemini Batch</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="sim-model"
                  className="mb-1.5 block text-xs font-medium text-[#CBD5E1]"
                >
                  Target Model
                </label>
                <select
                  id="sim-model"
                  value={params.model}
                  onChange={(e) => handleModelChange(e.target.value)}
                  className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 text-sm text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
                >
                  {providerModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* SLA Window */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
                Target SLA Deadline
              </span>
              <div className="grid grid-cols-4 gap-1.5">
                {SLA_OPTIONS.map((hrs) => {
                  const active = params.slaHours === hrs;
                  return (
                    <button
                      key={hrs}
                      type="button"
                      onClick={() =>
                        setParams((p) => ({
                          ...p,
                          slaHours: hrs,
                          stallAtHour: Math.min(p.stallAtHour, Math.max(1, hrs - 2)),
                        }))
                      }
                      className={`nowrap-control cursor-pointer rounded-md border px-2 py-2 text-xs font-mono font-medium transition ${
                        active
                          ? "border-[#22C55E] bg-[#22C55E]/15 text-[#22C55E]"
                          : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1] hover:border-[#374A6D]"
                      }`}
                    >
                      {hrs}h SLA
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sliders */}
            <div>
              <div className="mb-1 flex justify-between text-xs">
                <label htmlFor="sim-dup" className="font-medium text-[#CBD5E1]">
                  SHA-256 Duplicate Rate
                </label>
                <span className="font-mono tabular-nums text-[#22C55E]">
                  {Math.round(params.duplicateRate * 100)}%
                </span>
              </div>
              <input
                id="sim-dup"
                type="range"
                min={0}
                max={60}
                step={2}
                value={Math.round(params.duplicateRate * 100)}
                onChange={(e) =>
                  setParams((p) => ({ ...p, duplicateRate: Number(e.target.value) / 100 }))
                }
                className="w-full accent-[#22C55E]"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <label htmlFor="sim-stall" className="font-medium text-[#CBD5E1]">
                  Provider Batch Stall Hour
                </label>
                <span className="font-mono tabular-nums text-[#F59E0B]">
                  {params.stallAtHour >= params.slaHours ? "No stall" : `Hour ${params.stallAtHour}`}
                </span>
              </div>
              <input
                id="sim-stall"
                type="range"
                min={1}
                max={params.slaHours}
                step={1}
                value={params.stallAtHour}
                onChange={(e) =>
                  setParams((p) => ({ ...p, stallAtHour: Number(e.target.value) }))
                }
                className="w-full accent-[#F59E0B]"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex justify-between text-xs">
                  <label htmlFor="sim-straggler" className="font-medium text-[#CBD5E1]">
                    Straggler Ratio
                  </label>
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    {Math.round(params.stragglerRatio * 100)}%
                  </span>
                </div>
                <input
                  id="sim-straggler"
                  type="range"
                  min={5}
                  max={60}
                  step={5}
                  value={Math.round(params.stragglerRatio * 100)}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, stragglerRatio: Number(e.target.value) / 100 }))
                  }
                  className="w-full accent-[#22C55E]"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-xs">
                  <label htmlFor="sim-429" className="font-medium text-[#CBD5E1]">
                    HTTP 429 Burst Rate
                  </label>
                  <span className="font-mono tabular-nums text-[#EF4444]">
                    {Math.round(params.rateLimit429Probability * 100)}%
                  </span>
                </div>
                <input
                  id="sim-429"
                  type="range"
                  min={0}
                  max={40}
                  step={2}
                  value={Math.round(params.rateLimit429Probability * 100)}
                  onChange={(e) =>
                    setParams((p) => ({
                      ...p,
                      rateLimit429Probability: Number(e.target.value) / 100,
                    }))
                  }
                  className="w-full accent-[#EF4444]"
                />
              </div>
            </div>

            {/* Custom Workspace Rate-Limit Overrides & Safety Margin */}
            <div className="grid grid-cols-3 gap-2 pt-1">
              <div>
                <label htmlFor="sim-rpm" className="mb-1 block text-[11px] font-medium text-[#CBD5E1]">
                  Tier RPM
                </label>
                <input
                  id="sim-rpm"
                  type="number"
                  min={50}
                  max={50000}
                  step={100}
                  value={params.customRpm ?? sim.effectiveRpm}
                  onChange={(e) =>
                    setParams((p) => ({
                      ...p,
                      customRpm: Math.max(50, Number(e.target.value) || 50),
                    }))
                  }
                  className="h-9 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2 font-mono text-xs tabular-nums text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="sim-tpm" className="mb-1 block text-[11px] font-medium text-[#CBD5E1]">
                  Tier TPM
                </label>
                <input
                  id="sim-tpm"
                  type="number"
                  min={10000}
                  max={20000000}
                  step={50000}
                  value={params.customTpm ?? sim.effectiveTpm}
                  onChange={(e) =>
                    setParams((p) => ({
                      ...p,
                      customTpm: Math.max(10000, Number(e.target.value) || 10000),
                    }))
                  }
                  className="h-9 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2 font-mono text-xs tabular-nums text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="sim-kappa" className="mb-1 block text-[11px] font-medium text-[#CBD5E1]">
                  Margin κ
                </label>
                <input
                  id="sim-kappa"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={params.safetyFactorKappa}
                  onChange={(e) =>
                    setParams((p) => ({
                      ...p,
                      safetyFactorKappa: Math.min(1, Math.max(0, Number(e.target.value) || 0)),
                    }))
                  }
                  className="h-9 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2 font-mono text-xs tabular-nums text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Right 8 columns: Live Telemetry & Pipeline Flow */}
        <section
          aria-label="Queue Simulation Telemetry"
          className="flex flex-col justify-between rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-8"
        >
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-base font-semibold text-[#F8FAFC]">
                  Dual-Lane SLA Queue Telemetry
                </h2>
                <span
                  className={`nowrap-control inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs font-medium ${
                    sim.slaMet
                      ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]"
                      : "border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]"
                  }`}
                >
                  {sim.slaMet ? (
                    <IconCheck size={13} stroke={2} aria-hidden="true" />
                  ) : (
                    <IconAlertTriangle size={13} stroke={2} aria-hidden="true" />
                  )}
                  <span>{sim.slaMet ? "0 Missed SLAs" : "SLA Capacity Exceeded"}</span>
                </span>
                {currentPoint?.spilloverActive && (
                  <span className="nowrap-control inline-flex items-center gap-1 rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-2.5 py-0.5 font-mono text-xs font-medium text-[#FCD34D]">
                    <IconActivity size={13} stroke={2} aria-hidden="true" />
                    <span>Fast-Lane Spillover Active</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (cursorIndex >= sim.timeline.length - 1) {
                      setCursorIndex(0);
                    }
                    setIsPlaying((p) => !p);
                  }}
                  className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#22C55E] px-3 py-1.5 text-xs font-semibold text-[#052E16] transition hover:bg-[#4ADE80] active:scale-[0.98]"
                >
                  {isPlaying ? (
                    <IconPlayerPause size={14} stroke={2} aria-hidden="true" />
                  ) : (
                    <IconPlayerPlay size={14} stroke={2} aria-hidden="true" />
                  )}
                  <span>{isPlaying ? "Pause" : "Replay"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCursorIndex(0);
                    setIsPlaying(true);
                  }}
                  className="nowrap-control inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#374A6D] bg-[#161F31] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#22C55E]"
                >
                  <IconRefresh size={14} stroke={1.75} aria-hidden="true" />
                  <span>
                    Reset<span className="sr-only"> simulation playback</span>
                  </span>
                </button>
              </div>
            </div>

            {/* Key Metric Strip (Weighted Primary vs Secondary) */}
            <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-[#22C55E]/30 bg-[#0B1220] p-3">
                <div className="text-xs text-[#94A3B8]">Blended Cost (batchpilot)</div>
                <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#4ADE80]">
                  ${sim.cost.batchpilotCostUsd.toFixed(2)}
                </div>
                <div className="mt-0.5 font-mono text-xs tabular-nums text-[#94A3B8]">
                  -{sim.cost.savingsVsSyncPct.toFixed(1)}% vs ${sim.cost.naiveSyncCostUsd.toFixed(2)} sync
                </div>
              </div>

              <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                <div className="text-xs text-[#94A3B8]">Clock & Progress</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F8FAFC]">
                  {currentPoint?.hourLabel ?? "0.0h"} / {params.slaHours}h
                </div>
                <div className="mt-0.5 font-mono text-xs tabular-nums text-[#94A3B8]">
                  {completionPct.toFixed(1)}% resolved
                </div>
              </div>

              <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                <div className="text-xs text-[#94A3B8]">SHA-256 Cache Hits</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#38BDF8]">
                  {sim.dedupHits.toLocaleString()}
                </div>
                <div className="mt-0.5 font-mono text-xs tabular-nums text-[#94A3B8]">
                  ${sim.cost.dedupSavedUsd.toFixed(2)} billed at $0.00
                </div>
              </div>

              <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                <div className="text-xs text-[#94A3B8]">AIMD 429 Recovery</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F8FAFC]">
                  {currentPoint?.aimdRatePerSec ?? sim.syncItemsPerSec} req/s
                </div>
                <div className="mt-0.5 font-mono text-xs tabular-nums text-[#94A3B8]">
                  {currentPoint?.rate429Events ?? 0} total 429 backoffs
                </div>
              </div>
            </div>

            {/* Dual-Lane SVG Progress & AIMD Throughput Chart */}
            <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                className="h-56 w-full overflow-visible"
                role="img"
                aria-label="Batch completion and AIMD fast-lane spillover throughput timeline"
              >
                {/* Horizontal hairline gridlines */}
                {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = padT + plotH * (1 - frac);
                  return (
                    <g key={frac}>
                      <line
                        x1={padL}
                        x2={padL + plotW}
                        y1={y}
                        y2={y}
                        stroke="#1E293B"
                        strokeWidth={1}
                      />
                      <text
                        x={padL - 8}
                        y={y + 4}
                        textAnchor="end"
                        className="fill-[#94A3B8] font-mono text-[10px]"
                      >
                        {Math.round(frac * 100)}%
                      </text>
                    </g>
                  );
                })}

                {/* Spillover trigger vertical line */}
                {spilloverX !== null && (
                  <g>
                    <line
                      x1={spilloverX}
                      x2={spilloverX}
                      y1={padT}
                      y2={padT + plotH}
                      stroke="#F59E0B"
                      strokeDasharray="4 4"
                      strokeWidth={1.5}
                    />
                    <text
                      x={spilloverX > padL + plotW * 0.72 ? spilloverX - 6 : spilloverX + 6}
                      y={padT + 12}
                      textAnchor={spilloverX > padL + plotW * 0.72 ? "end" : "start"}
                      className="fill-[#FCD34D] font-mono text-[10px]"
                    >
                      Spillover ({((sim.spilloverMinute ?? 0) / 60).toFixed(1)}h)
                    </text>
                  </g>
                )}

                {/* AIMD rate curve */}
                {aimdPath && (
                  <path
                    d={aimdPath}
                    fill="none"
                    stroke="#F59E0B"
                    strokeWidth={1.75}
                    strokeOpacity={0.85}
                  />
                )}

                {/* Lane A Batch completion */}
                {batchPath && (
                  <path d={batchPath} fill="none" stroke="#38BDF8" strokeWidth={2} />
                )}

                {/* Total (Batch + Fast-Lane) completion */}
                {totalPath && (
                  <path d={totalPath} fill="none" stroke="#22C55E" strokeWidth={2.5} />
                )}

                {/* Direct end-of-line series labels */}
                {visibleSlice.length > 0 && (
                  <g>
                    <text
                      x={toX(visibleSlice.length - 1) + 6}
                      y={toYCompletion(
                        visibleSlice[visibleSlice.length - 1].batchCompleted +
                          visibleSlice[visibleSlice.length - 1].fastLaneCompleted
                      ) + 3}
                      className="fill-[#4ADE80] font-mono text-[10px] font-semibold"
                    >
                      Total Done
                    </text>
                    <text
                      x={toX(visibleSlice.length - 1) + 6}
                      y={toYCompletion(visibleSlice[visibleSlice.length - 1].batchCompleted) + 14}
                      className="fill-[#38BDF8] font-mono text-[10px]"
                    >
                      Batch Lane
                    </text>
                    <text
                      x={toX(visibleSlice.length - 1) + 6}
                      y={toYRate(visibleSlice[visibleSlice.length - 1].aimdRatePerSec) + 3}
                      className="fill-[#FCD34D] font-mono text-[10px]"
                    >
                      AIMD Rate
                    </text>
                  </g>
                )}

                {/* X-axis endpoints */}
                <text
                  x={padL}
                  y={chartH - 6}
                  className="fill-[#94A3B8] font-mono text-[10px]"
                >
                  0.0h
                </text>
                <text
                  x={padL + plotW}
                  y={chartH - 6}
                  textAnchor="end"
                  className="fill-[#94A3B8] font-mono text-[10px]"
                >
                  {params.slaHours}.0h SLA
                </text>
              </svg>
            </div>
          </div>

          {/* Interactive Timeline Scrubber */}
          <div className="mt-4">
            <div className="mb-1 flex items-center justify-between text-xs text-[#CBD5E1]">
              <label htmlFor="sim-scrubber" className="font-medium">
                Timeline Scrubber
              </label>
              <span className="font-mono tabular-nums text-[#94A3B8]">
                Pending Unique:{" "}
                <strong className="text-[#F8FAFC]">
                  {(currentPoint?.remainingPending ?? 0).toLocaleString()}
                </strong>{" "}
                | Fast-Lane Drained:{" "}
                <strong className="text-[#FCD34D]">
                  {(currentPoint?.fastLaneCompleted ?? 0).toLocaleString()}
                </strong>
              </span>
            </div>
            <input
              id="sim-scrubber"
              type="range"
              min={0}
              max={Math.max(0, sim.timeline.length - 1)}
              value={cursorIndex}
              onChange={(e) => {
                setIsPlaying(false);
                setCursorIndex(Number(e.target.value));
              }}
              className="w-full accent-[#22C55E]"
            />
          </div>
        </section>
      </div>

      {/* 3-Way Strategy Comparison */}
      <section className="rounded-lg border border-[#25324A] bg-[#111827] p-5">
        <h3 className="mb-3 text-sm font-semibold text-[#F8FAFC]">
          3-Way Execution Strategy Comparison
        </h3>
        <div className="overflow-x-auto rounded-md border border-[#25324A]">
          <table className="w-full min-w-[540px] text-left text-xs">
            <thead className="bg-[#0B1220] text-[#94A3B8]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Strategy</th>
                <th className="px-4 py-2.5 text-right font-medium">Total Cost</th>
                <th className="px-4 py-2.5 text-right font-medium">Savings vs Sync</th>
                <th className="px-4 py-2.5 text-right font-medium">Finish Window</th>
                <th className="px-4 py-2.5 text-right font-medium">SLA Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
              {sim.comparison.map((row) => (
                <tr
                  key={row.strategy}
                  className={row.strategy === "batchpilot" ? "bg-[#22C55E]/10" : "bg-[#111827]"}
                >
                  <td className="px-4 py-2.5 font-sans font-medium text-[#F8FAFC]">{row.label}</td>
                  <td className="px-4 py-2.5 text-right text-[#F8FAFC]">
                    ${row.costUsd.toFixed(2)}
                  </td>
                  <td className="px-4 py-2.5 text-right text-[#4ADE80]">
                    {row.savingsPct > 0 ? `-${row.savingsPct.toFixed(1)}%` : "0.0%"}
                  </td>
                  <td className="px-4 py-2.5 text-right text-[#CBD5E1]">
                    {row.completionHours}h / {params.slaHours}h
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <span
                      className={`nowrap-control rounded-full border px-2 py-0.5 text-[11px] ${
                        row.slaMet
                          ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]"
                          : "border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]"
                      }`}
                    >
                      {row.slaMet ? "SLA Met" : "Missed SLA"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Bottom Row: Pipeline Flow Breakdown & Event Telemetry Log */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-6">
          <h3 className="mb-4 text-sm font-semibold text-[#F8FAFC]">
            Routing & Cost Breakdown ({sim.shardsCount} JSONL Shard{sim.shardsCount > 1 ? "s" : ""})
          </h3>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-md border border-[#25324A] bg-[#0B1220] px-3.5 py-2.5">
              <span className="text-[#CBD5E1]">1. SHA-256 Content-Hash Cache</span>
              <span className="font-mono tabular-nums text-[#38BDF8]">
                {sim.dedupHits.toLocaleString()} hits ($0.00)
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[#25324A] bg-[#0B1220] px-3.5 py-2.5">
              <span className="text-[#CBD5E1]">2. Lane A: 50%-Off Async Batch API</span>
              <span className="font-mono tabular-nums text-[#4ADE80]">
                {sim.batchCompleted.toLocaleString()} items (-${sim.cost.batchDiscountSavedUsd.toFixed(2)})
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[#25324A] bg-[#0B1220] px-3.5 py-2.5">
              <span className="text-[#CBD5E1]">3. Lane B: AIMD Sync Fast-Lane Spillover</span>
              <span className="font-mono tabular-nums text-[#FCD34D]">
                {sim.fastLaneCompleted.toLocaleString()} items (+${sim.cost.spilloverCostPremiumUsd.toFixed(2)} premium)
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[#25324A] bg-[#0B1220] px-3.5 py-2.5">
              <span className="text-[#CBD5E1]">4. AST Partial-JSON Repair & DLQ Gate</span>
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                {sim.repairedRows.toLocaleString()} auto-repaired | {sim.dlqRows.toLocaleString()} DLQ
              </span>
            </div>
          </div>
        </section>

        <section className="rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-6">
          <h3 className="mb-4 text-sm font-semibold text-[#F8FAFC]">Scheduler Event Log</h3>
          <div className="max-h-52 space-y-2 overflow-y-auto pr-1 font-mono text-xs">
            {sim.events.map((ev, i) => (
              <div
                key={`${ev.type}-${i}`}
                className="flex items-start justify-between gap-3 rounded-md border border-[#1E293B] bg-[#0B1220] px-3 py-2"
              >
                <span className="text-[#CBD5E1]">{ev.message}</span>
                <span className="nowrap-control rounded bg-[#161F31] px-2 py-0.5 text-[11px] text-[#94A3B8]">
                  {(ev.timestampMs / 3_600_000).toFixed(1)}h
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
