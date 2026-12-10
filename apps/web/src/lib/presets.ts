import type { JsonSchemaNode } from "@batchpilot/repair";

export interface RepairPreset {
  id: string;
  label: string;
  schemaId: string;
  rawText: string;
}

export const SCHEMA_PRESETS: Record<
  string,
  { id: string; label: string; schema: JsonSchemaNode }
> = {
  ticket_triage: {
    id: "ticket_triage",
    label: "Support Ticket Triage",
    schema: {
      type: "object",
      required: ["ticket_id", "priority", "category", "needs_escalation", "confidence"],
      properties: {
        ticket_id: { type: "string" },
        priority: { type: "string", enum: ["p0", "p1", "p2", "p3"] },
        category: {
          type: "string",
          enum: ["billing", "auth", "performance", "data_pipeline", "compliance", "api"],
        },
        needs_escalation: { type: "boolean" },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        summary: { type: "string" },
      },
    },
  },
  invoice_extract: {
    id: "invoice_extract",
    label: "Invoice Line-Item Extract",
    schema: {
      type: "object",
      required: ["invoice_id", "currency", "subtotal", "tax_paid", "line_items"],
      properties: {
        invoice_id: { type: "string" },
        currency: { type: "string", enum: ["USD", "EUR", "GBP"] },
        subtotal: { type: "number" },
        tax_paid: { type: "boolean" },
        line_items: {
          type: "array",
          items: {
            type: "object",
            required: ["sku", "qty", "unit_price"],
            properties: {
              sku: { type: "string" },
              qty: { type: "integer" },
              unit_price: { type: "number" },
            },
          },
        },
      },
    },
  },
};

export const REPAIR_PRESETS: RepairPreset[] = [
  {
    id: "fence_coercion",
    label: "Markdown Fence + String Scalars",
    schemaId: "ticket_triage",
    rawText:
      '```json\n{\n  "ticket_id": "TKT-1001",\n  "priority": "p1",\n  "category": "data_pipeline",\n  "needs_escalation": "true",\n  "confidence": "0.94",\n  "summary": "Tax column missing on Q3 freight export"\n}\n```',
  },
  {
    id: "truncated_key",
    label: "Truncated Array & Dangling Key",
    schemaId: "invoice_extract",
    rawText:
      'Here is the extracted invoice:\n{\n  "invoice_id": "INV-4821",\n  "currency": "USD",\n  "subtotal": "1,250.50",\n  "tax_paid": "true",\n  "line_items": [\n    {"sku": "CLD-10", "qty": "2", "unit_price": 450.25},\n    {"sku": "CLD-22", "qty": 1, "unit_price": 350.00},\n    {"sku": "SUP-01", "qty":',
  },
  {
    id: "trailing_comma_string",
    label: "Unterminated String & Trailing Comma",
    schemaId: "ticket_triage",
    rawText:
      '{"ticket_id":"TKT-1003","priority":"p2","category":"performance","needs_escalation":false,"confidence":0.87,"summary":"Order table takes 14s on 90-day filter',
  },
  {
    id: "python_comments",
    label: "Python Literals & JS Comments",
    schemaId: "ticket_triage",
    rawText:
      '{/* batch worker 04 */ ticket_id:"TKT-1004", priority:"p0", category:"auth", needs_escalation:True, confidence:0.98, summary:None}',
  },
  {
    id: "interior_quotes",
    label: "Unescaped Interior Quotes",
    schemaId: "ticket_triage",
    rawText:
      '{"ticket_id":"TKT-1008","priority":"p1","category":"api","needs_escalation":true,"confidence":0.91,"summary":"Client received "429 Too Many Requests" without Retry-After header"}',
  },
  {
    id: "unrecoverable_dlq",
    label: "Unrecoverable Prose (DLQ Route)",
    schemaId: "ticket_triage",
    rawText:
      "I cannot classify this support ticket because the attached payload lacked HTTP response headers and account tier context.",
  },
];

export interface DatasetPreset {
  id: string;
  label: string;
  format: "csv" | "ndjson";
  systemPrompt: string;
  userPromptTemplate: string;
  datasetText: string;
  jsonSchema: JsonSchemaNode;
}

export const DATASET_PRESETS: DatasetPreset[] = [
  {
    id: "support_tickets",
    label: "Support Tickets (CSV, 25% Duplicates)",
    format: "csv",
    systemPrompt:
      "Classify the support ticket and return valid JSON matching the schema.",
    userPromptTemplate:
      "Customer: {{customer}} ({{tier}})\nSubject: {{subject}}\nBody: {{body}}",
    jsonSchema: SCHEMA_PRESETS.ticket_triage.schema,
    datasetText: `id,customer,subject,body,tier
TKT-1001,Acme Freight,Invoice PDF failed to parse,"Uploaded Q3 freight manifest PDF but line item tax column returned empty in export.",enterprise
TKT-1002,Northstar Bio,SSO SAML callback 403,"Okta SAML login throws HTTP 403 after rotating IdP certificate this morning.",enterprise
TKT-1003,Cedar Retail,Slow dashboard load,"Order history table takes 14 seconds when filtering by last 90 days.",pro
TKT-1004,Acme Freight,Invoice PDF failed to parse,"Uploaded Q3 freight manifest PDF but line item tax column returned empty in export.",enterprise
TKT-1005,Harbor Logistics,Webhook retry storm,"Our endpoint returned 502 for 3 minutes and received 400 duplicate webhook payloads.",enterprise
TKT-1006,Pinecone Media,Export CSV encoding,"UTF-8 characters in German customer names appear garbled when opening export in Excel.",starter
TKT-1007,Northstar Bio,SSO SAML callback 403,"Okta SAML login throws HTTP 403 after rotating IdP certificate this morning.",enterprise
TKT-1008,Veloce Labs,API rate limit header missing,"429 responses on /v2/events do not include Retry-After header for backoff clients.",pro
TKT-1009,Bluewater Health,HIPAA BAA copy request,"Need countersigned Business Associate Agreement PDF before production rollout on Friday.",enterprise
TKT-1010,Cedar Retail,Slow dashboard load,"Order history table takes 14 seconds when filtering by last 90 days.",pro`,
  },
  {
    id: "crm_enrichment",
    label: "B2B CRM Enrichment (NDJSON)",
    format: "ndjson",
    systemPrompt:
      "Infer industry segment, ICP fit score (0-1), and primary cloud stack as JSON.",
    userPromptTemplate:
      "Company: {{company}} ({{domain}})\nHeadcount: {{employees}}\nNotes: {{notes}}",
    jsonSchema: {
      type: "object",
      required: ["company", "segment", "icp_score"],
      properties: {
        company: { type: "string" },
        segment: { type: "string" },
        icp_score: { type: "number" },
      },
    },
    datasetText: `{"custom_id":"crm-001","company":"Kestrel Robotics","domain":"kestrelrobotics.io","employees":340,"notes":"Series B warehouse automation, uses ROS2 and AWS IoT"}
{"custom_id":"crm-002","company":"Mariner Analytics","domain":"mariner.ai","employees":85,"notes":"Maritime route fuel optimization SaaS for container fleets"}
{"custom_id":"crm-003","company":"Kestrel Robotics","domain":"kestrelrobotics.io","employees":340,"notes":"Series B warehouse automation, uses ROS2 and AWS IoT"}
{"custom_id":"crm-004","company":"Solstice Grid","domain":"solsticegrid.com","employees":520,"notes":"DERMS software for municipal utilities in Texas and California"}`,
  },
];
