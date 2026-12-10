export type RepairOperationType =
  | "STRIP_CONTROL_CHARS"
  | "STRIP_FENCE"
  | "STRIP_PREFIX"
  | "STRIP_SUFFIX"
  | "STRIP_COMMENT"
  | "NORMALIZE_QUOTE"
  | "ESCAPE_INTERIOR_QUOTE"
  | "NORMALIZE_LITERAL"
  | "DROP_TRAILING_COMMA"
  | "DROP_DANGLING_KEY"
  | "CLOSE_STRING"
  | "CLOSE_DELIMITER"
  | "COERCE_SCALAR";

export interface RepairOperation {
  type: RepairOperationType;
  offset: number;
  detail: string;
  inserted?: string;
  removed?: string;
}

export interface JsonRepairResult {
  originalText: string;
  repairedText: string;
  astRepaired: boolean;
  parseSuccess: boolean;
  parsed: unknown;
  operations: RepairOperation[];
  parseError?: string;
  durationMs: number;
}

export interface CoercionAuditEntry {
  path: string;
  fromValue: unknown;
  toValue: unknown;
  targetType: string;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface RepairAndValidateResult<T = unknown> {
  ok: boolean;
  data?: T;
  repaired: boolean;
  astRepaired: boolean;
  repairedText: string;
  coercedFields: CoercionAuditEntry[];
  operations: RepairOperation[];
  errors: ValidationIssue[];
  durationMs: number;
}

export interface JsonSchemaNode {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean" | "null" | Array<string>;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  items?: JsonSchemaNode;
  enum?: Array<string | number | boolean | null>;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  nullable?: boolean;
  additionalProperties?: boolean | JsonSchemaNode;
  [key: string]: unknown;
}
