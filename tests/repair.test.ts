import { describe, expect, it } from "vitest";
import { z } from "zod";
import { repairAndValidate, repairJson, type JsonSchemaNode } from "@batchpilot/repair";

const ticketJsonSchema: JsonSchemaNode = {
  type: "object",
  required: ["ticket_id", "priority", "needs_escalation", "confidence"],
  properties: {
    ticket_id: { type: "string" },
    priority: { type: "string", enum: ["p0", "p1", "p2", "p3"] },
    needs_escalation: { type: "boolean" },
    confidence: { type: "number" },
    tags: { type: "array", items: { type: "string" } },
  },
};

const ticketZodSchema = z.object({
  ticket_id: z.string(),
  priority: z.enum(["p0", "p1", "p2", "p3"]),
  needs_escalation: z.boolean(),
  confidence: z.number(),
  tags: z.array(z.string()).optional(),
});

describe("@batchpilot/repair", () => {
  const brokenCorpus: Array<{ name: string; raw: string; expectedId: string }> = [
    {
      name: "valid fast-path JSON",
      raw: '{"ticket_id":"T1","priority":"p1","needs_escalation":true,"confidence":0.95}',
      expectedId: "T1",
    },
    {
      name: "markdown json fence",
      raw: '```json\n{"ticket_id":"T2","priority":"p0","needs_escalation":true,"confidence":0.99}\n```',
      expectedId: "T2",
    },
    {
      name: "unclosed markdown fence with leading prose",
      raw: 'Sure, here is the JSON:\n```json\n{"ticket_id":"T3","priority":"p2","needs_escalation":false,"confidence":0.82',
      expectedId: "T3",
    },
    {
      name: "trailing prose after root object",
      raw: '{"ticket_id":"T4","priority":"p1","needs_escalation":false,"confidence":0.9} Hope that helps!',
      expectedId: "T4",
    },
    {
      name: "trailing comma in object and array",
      raw: '{"ticket_id":"T5","priority":"p3","needs_escalation":false,"confidence":0.7,"tags":["billing","pdf",],}',
      expectedId: "T5",
    },
    {
      name: "truncated dangling key with colon",
      raw: '{"ticket_id":"T6","priority":"p1","needs_escalation":true,"confidence":0.91,"summary":',
      expectedId: "T6",
    },
    {
      name: "truncated partial key string",
      raw: '{"ticket_id":"T7","priority":"p1","needs_escalation":true,"confidence":0.91,"summ',
      expectedId: "T7",
    },
    {
      name: "truncated inside string value",
      raw: '{"ticket_id":"T8","priority":"p1","needs_escalation":true,"confidence":0.88,"tags":["auth',
      expectedId: "T8",
    },
    {
      name: "python booleans and None",
      raw: '{"ticket_id":"T9","priority":"p0","needs_escalation":True,"confidence":0.95,"extra":None}',
      expectedId: "T9",
    },
    {
      name: "single-quoted JSON keys and values",
      raw: "{'ticket_id':'T10','priority':'p2','needs_escalation':false,'confidence':0.85}",
      expectedId: "T10",
    },
    {
      name: "unquoted object keys and JS comments",
      raw: '{/* header */ ticket_id:"T11", priority:"p1", // comment\n needs_escalation:true, confidence:0.9}',
      expectedId: "T11",
    },
    {
      name: "scalar drift stringified number and boolean",
      raw: '{"ticket_id":"T12","priority":"p1","needs_escalation":"true","confidence":"0.93"}',
      expectedId: "T12",
    },
    {
      name: "comma-formatted numeric string coercion",
      raw: '{"ticket_id":"T13","priority":"p2","needs_escalation":"FALSE","confidence":"1,250.5"}',
      expectedId: "T13",
    },
    {
      name: "unescaped interior quote inside string value",
      raw: '{"ticket_id":"T14","priority":"p1","needs_escalation":true,"confidence":0.9,"summary":"Clicked "Save" button"}',
      expectedId: "T14",
    },
    {
      name: "dangling backslash at EOF inside string",
      raw: '{"ticket_id":"T15","priority":"p1","needs_escalation":true,"confidence":0.9,"summary":"path\\',
      expectedId: "T15",
    },
  ];

  for (const tc of brokenCorpus) {
    it(`repairs and validates: ${tc.name}`, () => {
      const resJsonSchema = repairAndValidate(tc.raw, ticketJsonSchema);
      expect(resJsonSchema.ok).toBe(true);
      expect((resJsonSchema.data as { ticket_id: string }).ticket_id).toBe(tc.expectedId);

      const resZod = repairAndValidate(tc.raw, ticketZodSchema);
      expect(resZod.ok).toBe(true);
      expect(resZod.data?.ticket_id).toBe(tc.expectedId);
    });
  }

  it("records coercion audit entries and rejects lossy non-numeric strings to DLQ", () => {
    const coerced = repairAndValidate(
      '{"ticket_id":"T99","priority":"p1","needs_escalation":"true","confidence":"0.87"}',
      ticketJsonSchema
    );
    expect(coerced.ok).toBe(true);
    expect(coerced.coercedFields).toHaveLength(2);
    expect(coerced.data).toMatchObject({ needs_escalation: true, confidence: 0.87 });

    const unrecoverable = repairAndValidate(
      '{"ticket_id":"T100","priority":"p1","needs_escalation":"maybe","confidence":"high"}',
      ticketJsonSchema
    );
    expect(unrecoverable.ok).toBe(false);
    expect(unrecoverable.errors.length).toBeGreaterThanOrEqual(1);
  });

  it("handles deeply nested truncated arrays and objects cleanly", () => {
    const raw = '{"rows":[{"id":1,"items":[{"sku":"A1","qty":2},{"sku":"B2","qty":';
    const res = repairJson(raw);
    expect(res.parseSuccess).toBe(true);
    expect(res.parsed).toEqual({
      rows: [{ id: 1, items: [{ sku: "A1", qty: 2 }, { sku: "B2" }] }],
    });
  });
});
