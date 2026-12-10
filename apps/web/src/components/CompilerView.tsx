"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { BatchProviderName } from "@batchpilot/core";
import { PROVIDER_CATALOG } from "@batchpilot/providers";
import { IconDownload, IconFileUpload, IconPlayerPlay } from "@tabler/icons-react";
import { DATASET_PRESETS } from "@/lib/presets";

interface CompileApiResponse {
  provider: BatchProviderName;
  model: string;
  dedup: {
    stats: {
      totalSubmitted: number;
      uniqueCount: number;
      duplicateHits: number;
      dedupHitRatio: number;
      savedInputTokens: number;
    };
    duplicateToCanonicalId: Record<string, string>;
    hashToCanonicalId: Record<string, string>;
    uniquePreview: Array<{
      customId: string;
      contentHash: string;
      estimatedInputTokens: number;
      duplicateCount: number;
      duplicateIds: string[];
    }>;
  };
  shardPlan: {
    totalShards: number;
    totalUniqueItems: number;
    totalBytes: number;
    totalInputTokens: number;
  };
  shards: Array<{
    shardId: string;
    filename: string;
    itemCount: number;
    estimatedBytes: number;
    estimatedInputTokens: number;
    jsonlContent: string;
  }>;
  cost: {
    naiveSyncCostUsd: number;
    batchpilotCostUsd: number;
    savingsVsSyncPct: number;
  };
  n8nBlueprint: {
    name?: string;
    nodes?: Array<{
      id: string;
      name: string;
      type: string;
      parameters?: Record<string, unknown>;
    }>;
    [key: string]: unknown;
  };
}

function downloadFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function CompilerView() {
  const [presetId, setPresetId] = useState<string>(DATASET_PRESETS[0].id);
  const [provider, setProvider] = useState<BatchProviderName>("openai");
  const [model, setModel] = useState<string>("gpt-4o-mini");
  const [slaHours, setSlaHours] = useState<number>(12);
  const [systemPrompt, setSystemPrompt] = useState<string>(DATASET_PRESETS[0].systemPrompt);
  const [userPromptTemplate, setUserPromptTemplate] = useState<string>(
    DATASET_PRESETS[0].userPromptTemplate
  );
  const [schemaText, setSchemaText] = useState<string>(
    JSON.stringify(DATASET_PRESETS[0].jsonSchema, null, 2)
  );
  const [datasetText, setDatasetText] = useState<string>(DATASET_PRESETS[0].datasetText);
  const [compiled, setCompiled] = useState<CompileApiResponse | null>(null);
  const [selectedShardIdx, setSelectedShardIdx] = useState<number>(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("node-sla-gate");
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<"jsonl" | "n8n" | "dedup">("jsonl");

  const parsedSchema = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(schemaText) as Record<string, unknown> };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "Invalid JSON Schema",
      };
    }
  }, [schemaText]);

  const runCompile = async (override?: {
    datasetText?: string;
    provider?: BatchProviderName;
    model?: string;
    systemPrompt?: string;
    userPromptTemplate?: string;
    slaHours?: number;
    jsonSchema?: Record<string, unknown>;
  }) => {
    setLoading(true);
    setError(null);
    try {
      const schemaPayload =
        override?.jsonSchema ?? (parsedSchema.ok ? parsedSchema.value : undefined);
      const res = await fetch("/api/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          datasetText: override?.datasetText ?? datasetText,
          format: "auto",
          provider: override?.provider ?? provider,
          model: override?.model ?? model,
          systemPrompt: override?.systemPrompt ?? systemPrompt,
          userPromptTemplate: override?.userPromptTemplate ?? userPromptTemplate,
          slaHours: override?.slaHours ?? slaHours,
          jsonSchema: schemaPayload,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Compilation failed");
      setCompiled(json as CompileApiResponse);
      setSelectedShardIdx(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Compilation error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runCompile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoadPreset = (nextId: string) => {
    const preset = DATASET_PRESETS.find((p) => p.id === nextId);
    if (!preset) return;
    setPresetId(preset.id);
    setSystemPrompt(preset.systemPrompt);
    setUserPromptTemplate(preset.userPromptTemplate);
    setDatasetText(preset.datasetText);
    const nextSchemaStr = JSON.stringify(preset.jsonSchema, null, 2);
    setSchemaText(nextSchemaStr);
    void runCompile({
      datasetText: preset.datasetText,
      systemPrompt: preset.systemPrompt,
      userPromptTemplate: preset.userPromptTemplate,
      jsonSchema: preset.jsonSchema as Record<string, unknown>,
    });
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setDatasetText(text);
    void runCompile({ datasetText: text });
  };

  const handleProviderSelect = (nextProvider: BatchProviderName) => {
    const nextModel = PROVIDER_CATALOG[nextProvider].models[0].id;
    setProvider(nextProvider);
    setModel(nextModel);
    void runCompile({ provider: nextProvider, model: nextModel });
  };

  const activeShard = compiled?.shards[selectedShardIdx] ?? compiled?.shards[0];
  const n8nNodes = compiled?.n8nBlueprint?.nodes ?? [];
  const inspectedNode = n8nNodes.find((n) => n.id === selectedNodeId) ?? n8nNodes[0];

  const downloadAllShards = () => {
    if (!compiled) return;
    for (const shard of compiled.shards) {
      downloadFile(shard.filename, `${shard.jsonlContent}\n`, "application/x-ndjson");
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Input Dataset, Schema & Provider Config */}
        <section className="space-y-4 rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Provider JSONL &amp; n8n Compiler
            </h2>
            <label className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition hover:border-[#22C55E]">
              <IconFileUpload size={14} stroke={1.75} aria-hidden="true" />
              <span>Upload CSV/NDJSON</span>
              <input
                type="file"
                accept=".csv,.jsonl,.ndjson,.txt"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            {DATASET_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleLoadPreset(p.id)}
                className={`nowrap-control cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
                  presetId === p.id
                    ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                    : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1] hover:border-[#374A6D]"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="comp-provider" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Provider
              </label>
              <select
                id="comp-provider"
                value={provider}
                onChange={(e) => handleProviderSelect(e.target.value as BatchProviderName)}
                className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2.5 text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Gemini</option>
              </select>
            </div>

            <div>
              <label htmlFor="comp-model" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Model
              </label>
              <select
                id="comp-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2.5 text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
              >
                {PROVIDER_CATALOG[provider].models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="comp-sla" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                SLA (Hours)
              </label>
              <input
                id="comp-sla"
                type="number"
                min={1}
                max={48}
                value={slaHours}
                onChange={(e) => setSlaHours(Math.max(1, Number(e.target.value) || 12))}
                className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2.5 font-mono text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="comp-system" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
              System Prompt
            </label>
            <input
              id="comp-system"
              type="text"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="comp-template" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
              User Prompt Template ({"{{field}}"} interpolation)
            </label>
            <textarea
              id="comp-template"
              rows={2}
              value={userPromptTemplate}
              onChange={(e) => setUserPromptTemplate(e.target.value)}
              className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-2.5 font-mono text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="comp-schema" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
              Structured Output JSON Schema
            </label>
            <textarea
              id="comp-schema"
              rows={4}
              value={schemaText}
              onChange={(e) => setSchemaText(e.target.value)}
              spellCheck={false}
              className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-2.5 font-mono text-xs text-[#94A3B8] focus:border-[#22C55E] focus:outline-none"
            />
            {!parsedSchema.ok && (
              <p role="alert" className="mt-1 font-mono text-xs text-[#FCA5A5]">
                Schema error: {parsedSchema.error}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="comp-dataset" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
              Dataset (CSV or NDJSON)
            </label>
            <textarea
              id="comp-dataset"
              rows={6}
              value={datasetText}
              onChange={(e) => setDatasetText(e.target.value)}
              spellCheck={false}
              className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-2.5 font-mono text-xs text-[#CBD5E1] focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => runCompile()}
            disabled={loading || !parsedSchema.ok}
            className="nowrap-control inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-[#22C55E] px-4 py-2.5 text-xs font-semibold text-[#052E16] transition hover:bg-[#4ADE80] disabled:opacity-50"
          >
            <IconPlayerPlay size={14} stroke={2} aria-hidden="true" />
            <span>{loading ? "Compiling Shards..." : "Compile Provider Shards & n8n Blueprint"}</span>
          </button>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]"
            >
              {error}
            </div>
          )}
        </section>

        {/* Right: Compiled Output Preview & Downloads */}
        <section className="flex flex-col rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-7">
          {compiled && (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                  <div className="text-xs text-[#94A3B8]">Input Rows</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F8FAFC]">
                    {compiled.dedup.stats.totalSubmitted}
                  </div>
                </div>
                <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                  <div className="text-xs text-[#94A3B8]">Unique Compiled</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ADE80]">
                    {compiled.dedup.stats.uniqueCount}
                  </div>
                </div>
                <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                  <div className="text-xs text-[#94A3B8]">SHA-256 Hits</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#38BDF8]">
                    {compiled.dedup.stats.duplicateHits} (
                    {(compiled.dedup.stats.dedupHitRatio * 100).toFixed(0)}%)
                  </div>
                </div>
                <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                  <div className="text-xs text-[#94A3B8]">Estimated Savings</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ADE80]">
                    -{compiled.cost.savingsVsSyncPct.toFixed(1)}%
                  </div>
                </div>
              </div>

              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Compiler artifact views">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === "jsonl"}
                    onClick={() => setPreviewTab("jsonl")}
                    className={`nowrap-control cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium ${
                      previewTab === "jsonl"
                        ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                        : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
                    }`}
                  >
                    Provider JSONL ({compiled.shards.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === "dedup"}
                    onClick={() => setPreviewTab("dedup")}
                    className={`nowrap-control cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium ${
                      previewTab === "dedup"
                        ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                        : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
                    }`}
                  >
                    SHA-256 Dedup Map
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === "n8n"}
                    onClick={() => setPreviewTab("n8n")}
                    className={`nowrap-control cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium ${
                      previewTab === "n8n"
                        ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                        : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
                    }`}
                  >
                    n8n Graph &amp; JSON
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  {activeShard && (
                    <button
                      type="button"
                      onClick={downloadAllShards}
                      className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-[#22C55E]"
                    >
                      <IconDownload size={14} stroke={1.75} aria-hidden="true" />
                      <span>
                        {compiled.shards.length > 1
                          ? `All Shards (${compiled.shards.length})`
                          : "Download .jsonl"}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      downloadFile(
                        `dedup-manifest-${compiled.provider}.json`,
                        JSON.stringify(compiled.dedup, null, 2),
                        "application/json"
                      )
                    }
                    className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-[#22C55E]"
                  >
                    <IconDownload size={14} stroke={1.75} aria-hidden="true" />
                    <span>Dedup Map</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadFile(
                        `batchpilot-${compiled.provider}-n8n.json`,
                        JSON.stringify(compiled.n8nBlueprint, null, 2),
                        "application/json"
                      )
                    }
                    className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-[#22C55E]"
                  >
                    <IconDownload size={14} stroke={1.75} aria-hidden="true" />
                    <span>n8n JSON</span>
                  </button>
                </div>
              </div>

              {previewTab === "jsonl" && activeShard && (
                <div className="flex flex-1 flex-col gap-2">
                  {compiled.shards.length > 1 && (
                    <div className="flex flex-wrap gap-1.5">
                      {compiled.shards.map((s, idx) => (
                        <button
                          key={s.shardId}
                          type="button"
                          onClick={() => setSelectedShardIdx(idx)}
                          className={`nowrap-control cursor-pointer rounded border px-2.5 py-1 font-mono text-[11px] ${
                            idx === selectedShardIdx
                              ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                              : "border-[#25324A] bg-[#0B1220] text-[#94A3B8]"
                          }`}
                        >
                          {s.filename} ({s.itemCount})
                        </button>
                      ))}
                    </div>
                  )}
                  <pre className="max-h-[480px] flex-1 overflow-auto rounded-md border border-[#25324A] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#CBD5E1]">
                    {activeShard.jsonlContent}
                  </pre>
                </div>
              )}

              {previewTab === "dedup" && (
                <div className="max-h-[480px] flex-1 overflow-auto rounded-md border border-[#25324A]">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="bg-[#0B1220] text-[#94A3B8]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Canonical ID</th>
                        <th className="px-3 py-2 font-medium">SHA-256 Digest</th>
                        <th className="px-3 py-2 text-right font-medium">Tokens</th>
                        <th className="px-3 py-2 text-right font-medium">Cached Duplicates</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B]">
                      {compiled.dedup.uniquePreview.map((row) => (
                        <tr key={row.customId} className="bg-[#111827]">
                          <td className="px-3 py-2 text-[#4ADE80]">{row.customId}</td>
                          <td className="px-3 py-2 text-[#94A3B8]">
                            {row.contentHash.slice(0, 16)}...
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-[#F8FAFC]">
                            {row.estimatedInputTokens}
                          </td>
                          <td className="px-3 py-2 text-right text-[#38BDF8]">
                            {row.duplicateCount > 0 ? row.duplicateIds.join(", ") : "0"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {previewTab === "n8n" && (
                <div className="space-y-3">
                  {/* Interactive n8n Pipeline Node Selector */}
                  <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-3">
                    <div className="mb-2 text-xs font-medium text-[#CBD5E1]">
                      Workflow Pipeline ({n8nNodes.length} nodes)
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {n8nNodes.map((node, idx) => {
                        const isSelected = inspectedNode?.id === node.id;
                        return (
                          <button
                            key={node.id}
                            type="button"
                            onClick={() => setSelectedNodeId(node.id)}
                            className={`nowrap-control cursor-pointer rounded border px-2.5 py-1.5 font-mono text-[11px] transition ${
                              isSelected
                                ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                                : "border-[#25324A] bg-[#111827] text-[#CBD5E1] hover:border-[#374A6D]"
                            }`}
                          >
                            {idx + 1}. {node.name}
                          </button>
                        );
                      })}
                    </div>
                    {inspectedNode && (
                      <pre className="mt-3 max-h-40 overflow-auto rounded border border-[#1E293B] bg-[#111827] p-2.5 font-mono text-[11px] text-[#38BDF8]">
                        {JSON.stringify(
                          {
                            id: inspectedNode.id,
                            type: inspectedNode.type,
                            parameters: inspectedNode.parameters,
                          },
                          null,
                          2
                        )}
                      </pre>
                    )}
                  </div>

                  <pre className="max-h-72 overflow-auto rounded-md border border-[#25324A] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#CBD5E1]">
                    {JSON.stringify(compiled.n8nBlueprint, null, 2)}
                  </pre>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
