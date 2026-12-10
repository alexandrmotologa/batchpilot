import type { BatchProviderName, BatchRequestItem } from "./types.js";

export type DatasetRow = Record<string, string>;

/**
 * RFC-4180 compliant CSV parser supporting quoted commas, embedded newlines, and "" escapes.
 */
export function parseCsv(text: string): DatasetRow[] {
  const input = text.replace(/^\uFEFF/, "").trim();
  if (!input) return [];

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(field);
      field = "";
    } else if (ch === "\r" && input[i + 1] === "\n") {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
    } else {
      field += ch;
    }
  }

  currentRow.push(field);
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  const records: DatasetRow[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && row[0].trim() === "") continue;
    const obj: DatasetRow = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c] || `col_${c}`;
      obj[key] = (row[c] ?? "").trim();
    }
    records.push(obj);
  }

  return records;
}

export function parseNdjson(text: string): Array<Record<string, unknown>> {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return lines.map((line, index) => {
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("Row must be a JSON object");
      }
      return parsed as Record<string, unknown>;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid NDJSON on line ${index + 1}: ${message}`);
    }
  });
}

export function detectDatasetFormat(text: string): "ndjson" | "csv" {
  const firstLine = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .find((l) => l.trim().length > 0);
  if (firstLine && firstLine.trim().startsWith("{")) {
    return "ndjson";
  }
  return "csv";
}

export function renderPromptTemplate(template: string, row: Record<string, unknown>): string {
  if (!template.includes("{{")) {
    return `${template}\n\nRecord:\n${JSON.stringify(row)}`;
  }
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const value = row[key];
    return value === undefined || value === null ? "" : String(value);
  });
}

export interface BuildItemsOptions {
  provider: BatchProviderName;
  model: string;
  systemPrompt?: string;
  userPromptTemplate?: string;
  idField?: string;
  maxTokens?: number;
  temperature?: number;
  jsonSchema?: Record<string, unknown>;
  format?: "csv" | "ndjson" | "auto";
}

export function parseDatasetToItems(
  rawText: string,
  options: BuildItemsOptions
): BatchRequestItem[] {
  const format =
    options.format && options.format !== "auto" ? options.format : detectDatasetFormat(rawText);

  const rows: Array<Record<string, unknown>> =
    format === "ndjson" ? parseNdjson(rawText) : parseCsv(rawText);

  const idField = options.idField ?? "custom_id";
  const template = options.userPromptTemplate ?? "";

  return rows.map((row, idx) => {
    const fallbackId =
      row[idField] ?? row.id ?? row.ticket_id ?? row.customId ?? `item-${String(idx + 1).padStart(5, "0")}`;
    const customId = String(fallbackId);

    let userInput: string;
    if (template) {
      userInput = renderPromptTemplate(template, row);
    } else {
      const contentObj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k === idField || k === "id" || k === "custom_id" || k === "customId") continue;
        contentObj[k] = v;
      }
      userInput = JSON.stringify(contentObj);
    }

    return {
      customId,
      userInput,
      systemPrompt: options.systemPrompt,
      model: options.model,
      provider: options.provider,
      temperature: options.temperature ?? 0,
      maxTokens: options.maxTokens,
      jsonSchema: options.jsonSchema,
      metadata: row,
    };
  });
}
