import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeRequestHash,
  deduplicateItems,
  parseCsv,
  parseDatasetToItems,
  planShards,
  sha256Hex,
  ShardOversizeError,
  type BatchRequestItem,
} from "@batchpilot/core";
import { FileLedgerStore } from "@batchpilot/core/node";

describe("@batchpilot/core", () => {
  it("computes FIPS 180-4 SHA-256 digests identical to node:crypto", () => {
    const vectors = ["", "abc", "batchpilot-sha256-vector-12345", "Unicode € 🚀 payload"];
    for (const v of vectors) {
      const expected = createHash("sha256").update(v, "utf8").digest("hex");
      expect(sha256Hex(v)).toBe(expected);
    }
  });

  it("deduplicates requests with normalized whitespace and canonical key order", () => {
    const items: BatchRequestItem[] = [
      {
        customId: "a1",
        provider: "openai",
        model: "gpt-4o-mini",
        systemPrompt: "Classify   ticket",
        userInput: "SSO   403 error\r\nline 2",
      },
      {
        customId: "a2",
        provider: "openai",
        model: "gpt-4o-mini",
        systemPrompt: "Classify ticket",
        userInput: "SSO 403 error\nline 2",
      },
      {
        customId: "a3",
        provider: "openai",
        model: "gpt-4o-mini",
        systemPrompt: "Classify ticket",
        userInput: "Different ticket content",
      },
    ];

    expect(computeRequestHash(items[0])).toBe(computeRequestHash(items[1]));
    const dedup = deduplicateItems(items);
    expect(dedup.stats.totalSubmitted).toBe(3);
    expect(dedup.stats.uniqueCount).toBe(2);
    expect(dedup.stats.duplicateHits).toBe(1);
    expect(dedup.duplicateToCanonicalId.a2).toBe("a1");
  });

  it("parses RFC-4180 CSV with quoted commas and escaped quotes", () => {
    const csv = [
      'id,subject,body',
      '1,"Tax, VAT missing","Line ""A"" failed"',
      '2,Normal,"Simple body"',
    ].join("\n");
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0].subject).toBe("Tax, VAT missing");
    expect(rows[0].body).toBe('Line "A" failed');

    const items = parseDatasetToItems(csv, {
      provider: "anthropic",
      model: "claude-3-5-haiku-latest",
      userPromptTemplate: "Subject: {{subject}} | {{body}}",
    });
    expect(items[0].userInput).toBe('Subject: Tax, VAT missing | Line "A" failed');
  });

  it("splits items into shards respecting count, byte, and token ceilings", () => {
    const items: BatchRequestItem[] = Array.from({ length: 7 }, (_, idx) => ({
      customId: `id-${idx}`,
      provider: "openai",
      model: "gpt-4o-mini",
      userInput: `Classify support ticket payload #${idx} ` + "x".repeat(40),
    }));
    const dedup = deduplicateItems(items);
    const plan = planShards(dedup.uniqueItems, {
      maxItemsPerShard: 3,
      maxBytesPerShard: 1024 * 1024,
      maxTokensPerShard: 100_000,
    });
    expect(plan.totalShards).toBe(3);
    expect(plan.shards.map((s) => s.itemCount)).toEqual([3, 3, 1]);

    expect(() =>
      planShards(dedup.uniqueItems, {
        maxItemsPerShard: 10,
        maxBytesPerShard: 20,
        maxTokensPerShard: 100_000,
      })
    ).toThrow(ShardOversizeError);
  });

  it("persists and reloads FileLedgerStore idempotently for crash recovery", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-ledger-"));
    try {
      const ledgerPath = join(dir, "job.json");
      const items: BatchRequestItem[] = [
        { customId: "u1", provider: "openai", model: "gpt-4o-mini", userInput: "one" },
        { customId: "u2", provider: "openai", model: "gpt-4o-mini", userInput: "one" },
        { customId: "u3", provider: "openai", model: "gpt-4o-mini", userInput: "two" },
      ];
      const dedup = deduplicateItems(items);

      const store1 = await FileLedgerStore.loadOrCreate(ledgerPath);
      await store1.initialize("job-xyz", "openai", "gpt-4o-mini", Date.now() + 60_000, dedup);
      await store1.markCompleted("u1", "BATCH", {
        rawOutput: '{"ok":true}',
        parsedOutput: { ok: true },
        repaired: false,
        coercedFields: [],
      });

      const store2 = await FileLedgerStore.loadOrCreate(ledgerPath);
      await store2.initialize("job-xyz", "openai", "gpt-4o-mini", Date.now() + 60_000, dedup);
      expect(store2.getCompletedUniqueIds()).toEqual(["u1"]);
      expect(store2.getPendingUniqueIds()).toEqual(["u3"]);
      expect(store2.getSnapshot().items.u2.state).toBe("DEDUP_HIT");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
