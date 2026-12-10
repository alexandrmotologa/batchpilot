import { z } from "zod";
import { repairJson } from "./ast-repair.js";
import type {
  CoercionAuditEntry,
  JsonSchemaNode,
  RepairAndValidateResult,
  RepairOperation,
  ValidationIssue,
} from "./types.js";

function isJsonSchemaNode(schema: unknown): schema is JsonSchemaNode {
  return (
    typeof schema === "object" &&
    schema !== null &&
    !("_def" in schema) &&
    !("safeParse" in schema)
  );
}

function resolvePrimaryType(typeField: JsonSchemaNode["type"]): string | undefined {
  if (!typeField) return undefined;
  if (typeof typeField === "string") return typeField;
  return typeField.find((t) => t !== "null");
}

function isNullableSchema(node: JsonSchemaNode): boolean {
  if (node.nullable) return true;
  if (Array.isArray(node.type)) return node.type.includes("null");
  return false;
}

export function jsonSchemaToZod(node: JsonSchemaNode): z.ZodTypeAny {
  if (node.enum && node.enum.length > 0) {
    const literals = node.enum.map((val) => z.literal(val));
    const base =
      literals.length === 1
        ? literals[0]
        : z.union(literals as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
    return isNullableSchema(node) ? base.nullable() : base;
  }

  const primaryType = resolvePrimaryType(node.type);

  let zodNode: z.ZodTypeAny;
  switch (primaryType) {
    case "string": {
      let s = z.string();
      if (node.minLength !== undefined) s = s.min(node.minLength);
      if (node.maxLength !== undefined) s = s.max(node.maxLength);
      zodNode = s;
      break;
    }
    case "number": {
      let n = z.number().finite();
      if (node.minimum !== undefined) n = n.min(node.minimum);
      if (node.maximum !== undefined) n = n.max(node.maximum);
      zodNode = n;
      break;
    }
    case "integer": {
      let n = z.number().int().finite();
      if (node.minimum !== undefined) n = n.min(node.minimum);
      if (node.maximum !== undefined) n = n.max(node.maximum);
      zodNode = n;
      break;
    }
    case "boolean":
      zodNode = z.boolean();
      break;
    case "null":
      zodNode = z.null();
      break;
    case "array":
      zodNode = z.array(node.items ? jsonSchemaToZod(node.items) : z.unknown());
      break;
    case "object": {
      const requiredSet = new Set(node.required ?? []);
      const shape: Record<string, z.ZodTypeAny> = {};
      for (const [key, propSchema] of Object.entries(node.properties ?? {})) {
        const compiled = jsonSchemaToZod(propSchema);
        shape[key] = requiredSet.has(key) ? compiled : compiled.optional();
      }
      const baseObj = z.object(shape);
      zodNode = node.additionalProperties === false ? baseObj.strict() : baseObj.passthrough();
      break;
    }
    default:
      zodNode = z.unknown();
  }

  return isNullableSchema(node) ? zodNode.nullable() : zodNode;
}

function unwrapZodDef(schema: z.ZodTypeAny): { targetType: string; inner: z.ZodTypeAny } {
  let current: z.ZodTypeAny = schema;
  // Unwrap ZodOptional / ZodNullable / ZodDefault / ZodEffects
  for (let depth = 0; depth < 6; depth++) {
    const def = (current as unknown as { _def?: Record<string, unknown> })._def;
    if (!def) break;
    const typeName = String(def.typeName ?? "");
    if (
      typeName === "ZodOptional" ||
      typeName === "ZodNullable" ||
      typeName === "ZodDefault"
    ) {
      current = def.innerType as z.ZodTypeAny;
      continue;
    }
    if (typeName === "ZodEffects") {
      current = def.schema as z.ZodTypeAny;
      continue;
    }
    return { targetType: typeName, inner: current };
  }
  return { targetType: "unknown", inner: current };
}

function tryLosslessCoerceScalar(
  value: unknown,
  expectedType: "number" | "integer" | "boolean" | "string"
): { changed: boolean; value: unknown } {
  if (expectedType === "number" || expectedType === "integer") {
    if (typeof value === "string") {
      const trimmed = value.trim();
      // Support clean numeric strings like "42.50" or comma-separated thousands "1,250.5"
      const normalized = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed)
        ? trimmed.replace(/,/g, "")
        : trimmed;
      if (/^-?\d+(\.\d+)?$/.test(normalized)) {
        const num = Number(normalized);
        if (Number.isFinite(num)) {
          if (expectedType === "integer" && !Number.isInteger(num)) {
            return { changed: false, value };
          }
          return { changed: true, value: num };
        }
      }
    }
  } else if (expectedType === "boolean") {
    if (typeof value === "string") {
      const lower = value.trim().toLowerCase();
      if (lower === "true") return { changed: true, value: true };
      if (lower === "false") return { changed: true, value: false };
    }
  } else if (expectedType === "string") {
    if (typeof value === "number" || typeof value === "boolean") {
      return { changed: true, value: String(value) };
    }
  }
  return { changed: false, value };
}

function coerceByJsonSchema(
  value: unknown,
  schema: JsonSchemaNode,
  path: string,
  audit: CoercionAuditEntry[]
): unknown {
  if (value === null || value === undefined) return value;

  const primaryType = resolvePrimaryType(schema.type);
  if (primaryType === "object" && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const copy: Record<string, unknown> = { ...obj };
    for (const [key, propSchema] of Object.entries(schema.properties ?? {})) {
      if (key in copy) {
        const childPath = path ? `${path}.${key}` : key;
        copy[key] = coerceByJsonSchema(copy[key], propSchema, childPath, audit);
      }
    }
    return copy;
  }

  if (primaryType === "array" && Array.isArray(value) && schema.items) {
    return value.map((item, idx) =>
      coerceByJsonSchema(item, schema.items!, `${path}[${idx}]`, audit)
    );
  }

  if (
    primaryType === "number" ||
    primaryType === "integer" ||
    primaryType === "boolean" ||
    primaryType === "string"
  ) {
    const coerced = tryLosslessCoerceScalar(value, primaryType);
    if (coerced.changed) {
      audit.push({
        path: path || "$",
        fromValue: value,
        toValue: coerced.value,
        targetType: primaryType,
      });
      return coerced.value;
    }
  }

  return value;
}

function coerceByZod(
  value: unknown,
  schema: z.ZodTypeAny,
  path: string,
  audit: CoercionAuditEntry[]
): unknown {
  if (value === null || value === undefined) return value;
  const { targetType, inner } = unwrapZodDef(schema);
  const def = (inner as unknown as { _def?: Record<string, unknown> })._def ?? {};

  if (targetType === "ZodObject" && typeof value === "object" && !Array.isArray(value)) {
    const shapeGetter = def.shape as (() => Record<string, z.ZodTypeAny>) | Record<string, z.ZodTypeAny>;
    const shape = typeof shapeGetter === "function" ? shapeGetter() : shapeGetter ?? {};
    const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const [key, childSchema] of Object.entries(shape)) {
      if (key in copy) {
        const childPath = path ? `${path}.${key}` : key;
        copy[key] = coerceByZod(copy[key], childSchema, childPath, audit);
      }
    }
    return copy;
  }

  if (targetType === "ZodArray" && Array.isArray(value) && def.type) {
    const itemSchema = def.type as z.ZodTypeAny;
    return value.map((el, idx) => coerceByZod(el, itemSchema, `${path}[${idx}]`, audit));
  }

  let expected: "number" | "integer" | "boolean" | "string" | undefined;
  if (targetType === "ZodNumber") {
    const checks = (def.checks as Array<{ kind?: string }> | undefined) ?? [];
    expected = checks.some((c) => c.kind === "int") ? "integer" : "number";
  } else if (targetType === "ZodBoolean") {
    expected = "boolean";
  } else if (targetType === "ZodString") {
    expected = "string";
  }

  if (expected) {
    const coerced = tryLosslessCoerceScalar(value, expected);
    if (coerced.changed) {
      audit.push({
        path: path || "$",
        fromValue: value,
        toValue: coerced.value,
        targetType: expected,
      });
      return coerced.value;
    }
  }

  return value;
}

export function repairAndValidate<T = unknown>(
  rawText: string,
  schemaOrJsonSchema: z.ZodType<T> | JsonSchemaNode
): RepairAndValidateResult<T> {
  const repaired = repairJson(rawText);

  if (!repaired.parseSuccess) {
    return {
      ok: false,
      repaired: false,
      astRepaired: repaired.astRepaired,
      repairedText: repaired.repairedText,
      coercedFields: [],
      operations: repaired.operations,
      errors: [{ path: "$", message: repaired.parseError ?? "Invalid JSON" }],
      durationMs: repaired.durationMs,
    };
  }

  const coercedFields: CoercionAuditEntry[] = [];
  const operations: RepairOperation[] = [...repaired.operations];

  let coercedValue: unknown;
  let validator: z.ZodType<T>;

  if (isJsonSchemaNode(schemaOrJsonSchema)) {
    validator = jsonSchemaToZod(schemaOrJsonSchema) as z.ZodType<T>;
    coercedValue = coerceByJsonSchema(repaired.parsed, schemaOrJsonSchema, "", coercedFields);
  } else {
    validator = schemaOrJsonSchema;
    coercedValue = coerceByZod(repaired.parsed, schemaOrJsonSchema, "", coercedFields);
  }

  for (const entry of coercedFields) {
    operations.push({
      type: "COERCE_SCALAR",
      offset: 0,
      detail: `Coerced "${entry.path}" from ${JSON.stringify(entry.fromValue)} to ${JSON.stringify(entry.toValue)} (${entry.targetType})`,
    });
  }

  const validation = validator.safeParse(coercedValue);
  if (!validation.success) {
    const errors: ValidationIssue[] = validation.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join(".") : "$",
      message: issue.message,
    }));
    return {
      ok: false,
      repaired: repaired.astRepaired || coercedFields.length > 0,
      astRepaired: repaired.astRepaired,
      repairedText: JSON.stringify(coercedValue, null, 2),
      coercedFields,
      operations,
      errors,
      durationMs: repaired.durationMs,
    };
  }

  return {
    ok: true,
    data: validation.data,
    repaired: repaired.astRepaired || coercedFields.length > 0,
    astRepaired: repaired.astRepaired,
    repairedText: JSON.stringify(validation.data, null, 2),
    coercedFields,
    operations,
    errors: [],
    durationMs: repaired.durationMs,
  };
}
