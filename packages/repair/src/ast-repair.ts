import type { JsonRepairResult, RepairOperation } from "./types.js";

interface StackFrame {
  opener: "{" | "[";
  startOutIndex: number;
  expecting: "key_or_close" | "colon" | "value" | "comma_or_close";
  lastCommitIndex: number;
}

function nowHighResMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isIdentChar(ch: string): boolean {
  return /[a-zA-Z0-9_$]/.test(ch);
}

function nextNonWhitespaceChar(input: string, fromIndex: number): string {
  for (let i = fromIndex; i < input.length; i++) {
    if (!isWhitespace(input[i])) return input[i];
  }
  return "";
}

function stripFencesAndProse(
  raw: string,
  operations: RepairOperation[]
): string {
  let working = raw;

  // Strip ASCII control characters other than tab, LF, CR.
  const withoutCtrl = working.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  if (withoutCtrl !== working) {
    operations.push({
      type: "STRIP_CONTROL_CHARS",
      offset: 0,
      detail: "Removed invalid ASCII control characters",
    });
    working = withoutCtrl;
  }

  // Strip leading/trailing markdown code fences (including unclosed trailing fence).
  const fenceStartMatch = working.match(/```(?:json|json5|js|javascript)?\s*\r?\n?/i);
  if (fenceStartMatch && fenceStartMatch.index !== undefined) {
    const startIdx = fenceStartMatch.index;
    const afterOpen = startIdx + fenceStartMatch[0].length;
    const closeIdx = working.lastIndexOf("```");
    if (closeIdx > afterOpen) {
      operations.push({
        type: "STRIP_FENCE",
        offset: startIdx,
        detail: "Stripped enclosing markdown code fence",
      });
      working = working.slice(afterOpen, closeIdx);
    } else {
      operations.push({
        type: "STRIP_FENCE",
        offset: startIdx,
        detail: "Stripped unclosed opening markdown code fence",
      });
      working = working.slice(afterOpen);
    }
  }

  // Locate outermost root JSON delimiter ('{' or '[').
  let rootStart = -1;
  for (let i = 0; i < working.length; i++) {
    const ch = working[i];
    if (ch === "{" || ch === "[") {
      rootStart = i;
      break;
    }
  }

  if (rootStart > 0) {
    const prefix = working.slice(0, rootStart);
    if (prefix.trim().length > 0) {
      operations.push({
        type: "STRIP_PREFIX",
        offset: 0,
        detail: `Trimmed ${prefix.trim().length} leading non-JSON characters`,
        removed: prefix.trim().slice(0, 80),
      });
    }
    working = working.slice(rootStart);
  }

  return working.trimStart();
}

/**
 * Deterministic O(|y|) single-pass AST state scanner & stack closer for broken/truncated LLM JSON.
 */
export function repairJson(rawText: string): JsonRepairResult {
  const startTime = nowHighResMs();
  const operations: RepairOperation[] = [];

  // Fast path: already valid JSON
  try {
    const parsedFast = JSON.parse(rawText);
    return {
      originalText: rawText,
      repairedText: rawText,
      astRepaired: false,
      parseSuccess: true,
      parsed: parsedFast,
      operations: [],
      durationMs: Math.max(0.01, nowHighResMs() - startTime),
    };
  } catch {
    // Fall through to deterministic repair scanner.
  }

  const input = stripFencesAndProse(rawText, operations);
  if (!input || (input[0] !== "{" && input[0] !== "[")) {
    return {
      originalText: rawText,
      repairedText: input,
      astRepaired: operations.length > 0,
      parseSuccess: false,
      parsed: undefined,
      operations,
      parseError: "No JSON object or array root token found",
      durationMs: Math.max(0.01, nowHighResMs() - startTime),
    };
  }

  const out: string[] = [];
  const stack: StackFrame[] = [];

  let inString = false;
  let stringQuote: '"' | "'" = '"';
  let escaped = false;
  let currentStringIsKey = false;
  let currentStringStartOut = 0;
  let rootClosedAt = -1;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inString) {
      if (escaped) {
        out.push(ch);
        escaped = false;
        continue;
      }

      if (ch === "\\") {
        // If backslash sits directly at EOF, drop it instead of leaving dangling escape.
        if (i === input.length - 1) {
          operations.push({
            type: "CLOSE_STRING",
            offset: i,
            detail: "Dropped dangling trailing backslash before closing string",
            removed: "\\",
          });
          break;
        }
        out.push(ch);
        escaped = true;
        continue;
      }

      if (ch === stringQuote) {
        if (stringQuote === '"') {
          const nextCh = nextNonWhitespaceChar(input, i + 1);
          const validFollower = currentStringIsKey
            ? nextCh === ":" || nextCh === ""
            : nextCh === "," || nextCh === "}" || nextCh === "]" || nextCh === "";

          if (!validFollower) {
            out.push('\\"');
            operations.push({
              type: "ESCAPE_INTERIOR_QUOTE",
              offset: i,
              detail: "Escaped unescaped interior double quote inside string value",
              inserted: '\\"',
            });
            continue;
          }
        }

        out.push('"');
        inString = false;
        if (stack.length > 0) {
          const top = stack[stack.length - 1];
          if (top.opener === "{") {
            if (currentStringIsKey) {
              top.expecting = "colon";
            } else {
              top.expecting = "comma_or_close";
              top.lastCommitIndex = out.length;
            }
          } else {
            top.expecting = "comma_or_close";
            top.lastCommitIndex = out.length;
          }
        }
        continue;
      }

      if (ch === "\n" || ch === "\r") {
        out.push(ch === "\n" ? "\\n" : "\\r");
        operations.push({
          type: "STRIP_CONTROL_CHARS",
          offset: i,
          detail: "Escaped raw newline inside string literal",
        });
        continue;
      }

      out.push(ch);
      continue;
    }

    // Outside string literal
    if (isWhitespace(ch)) {
      out.push(ch);
      continue;
    }

    // Strip JS line comments (//...) and block comments (/*...*/)
    if (ch === "/" && input[i + 1] === "/") {
      const eol = input.indexOf("\n", i + 2);
      const end = eol === -1 ? input.length : eol;
      operations.push({
        type: "STRIP_COMMENT",
        offset: i,
        detail: "Removed single-line comment",
      });
      i = end - 1;
      continue;
    }
    if (ch === "/" && input[i + 1] === "*") {
      const endComment = input.indexOf("*/", i + 2);
      const end = endComment === -1 ? input.length : endComment + 2;
      operations.push({
        type: "STRIP_COMMENT",
        offset: i,
        detail: "Removed block comment",
      });
      i = end - 1;
      continue;
    }

    if (ch === "{" || ch === "[") {
      if (stack.length > 0 && stack[stack.length - 1].opener === "{" && stack[stack.length - 1].expecting === "comma_or_close") {
        // Missing comma before nested object/array
        out.push(",");
      }
      out.push(ch);
      stack.push({
        opener: ch,
        startOutIndex: out.length - 1,
        expecting: ch === "{" ? "key_or_close" : "value",
        lastCommitIndex: out.length,
      });
      continue;
    }

    if (ch === "}" || ch === "]") {
      // Remove any dangling comma or incomplete key before closing delimiter
      if (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.lastCommitIndex < out.length) {
          const tail = out.slice(top.lastCommitIndex).join("").trim();
          if (tail.startsWith(",") || (top.opener === "{" && (top.expecting === "colon" || top.expecting === "value"))) {
            out.length = top.lastCommitIndex;
            operations.push({
              type: tail.includes(":") ? "DROP_DANGLING_KEY" : "DROP_TRAILING_COMMA",
              offset: i,
              detail: `Trimmed trailing "${tail}" before ${ch}`,
              removed: tail,
            });
          }
        }
      }

      const expectedClose = stack.length > 0 && stack[stack.length - 1].opener === "[" ? "]" : "}";
      if (stack.length > 0) {
        if (ch !== expectedClose) {
          operations.push({
            type: "CLOSE_DELIMITER",
            offset: i,
            detail: `Replaced mismatched "${ch}" with "${expectedClose}"`,
            inserted: expectedClose,
            removed: ch,
          });
        }
        out.push(expectedClose);
        stack.pop();
        if (stack.length > 0) {
          const parent = stack[stack.length - 1];
          parent.expecting = "comma_or_close";
          parent.lastCommitIndex = out.length;
        } else {
          rootClosedAt = i;
          break;
        }
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (ch === "'") {
        operations.push({
          type: "NORMALIZE_QUOTE",
          offset: i,
          detail: "Normalized single quote to JSON double quote",
        });
      }
      const top = stack[stack.length - 1];
      currentStringIsKey = Boolean(top && top.opener === "{" && (top.expecting === "key_or_close" || top.expecting === "comma_or_close"));
      inString = true;
      stringQuote = ch;
      currentStringStartOut = out.length;
      out.push('"');
      continue;
    }

    if (ch === ":") {
      out.push(":");
      if (stack.length > 0 && stack[stack.length - 1].opener === "{") {
        stack[stack.length - 1].expecting = "value";
      }
      continue;
    }

    if (ch === ",") {
      const top = stack[stack.length - 1];
      if (top && top.expecting === "value" && top.lastCommitIndex === out.length) {
        // Duplicate comma
        operations.push({
          type: "DROP_TRAILING_COMMA",
          offset: i,
          detail: "Dropped redundant comma",
          removed: ",",
        });
        continue;
      }
      out.push(",");
      if (top) {
        top.expecting = top.opener === "{" ? "key_or_close" : "value";
      }
      continue;
    }

    // Literal tokens: true, false, null, numbers, Python True/False/None, NaN/Infinity
    if (isIdentChar(ch) || ch === "-") {
      let end = i + 1;
      while (end < input.length && (isIdentChar(input[end]) || input[end] === "." || input[end] === "+" || input[end] === "-")) {
        // Stop before another sign unless part of scientific notation e.g. 1e-5
        if ((input[end] === "+" || input[end] === "-") && input[end - 1].toLowerCase() !== "e") {
          break;
        }
        end += 1;
      }
      const token = input.slice(i, end);
      let normalized = token;
      if (token === "True") {
        normalized = "true";
        operations.push({ type: "NORMALIZE_LITERAL", offset: i, detail: "Converted Python True to true" });
      } else if (token === "False") {
        normalized = "false";
        operations.push({ type: "NORMALIZE_LITERAL", offset: i, detail: "Converted Python False to false" });
      } else if (token === "None" || token === "NaN" || token === "Infinity" || token === "-Infinity") {
        normalized = "null";
        operations.push({ type: "NORMALIZE_LITERAL", offset: i, detail: `Converted ${token} to null` });
      } else if (
        stack.length > 0 &&
        stack[stack.length - 1].opener === "{" &&
        stack[stack.length - 1].expecting === "key_or_close" &&
        nextNonWhitespaceChar(input, end) === ":"
      ) {
        // Unquoted object key
        normalized = JSON.stringify(token);
        operations.push({
          type: "NORMALIZE_QUOTE",
          offset: i,
          detail: `Quoted unquoted object key "${token}"`,
        });
        out.push(normalized);
        stack[stack.length - 1].expecting = "colon";
        i = end - 1;
        continue;
      }

      // Check for truncated number like "12." or "-" at EOF
      if (end === input.length && (normalized === "-" || normalized.endsWith(".") || /[eE][+-]?$/.test(normalized))) {
        operations.push({
          type: "DROP_DANGLING_KEY",
          offset: i,
          detail: `Dropped incomplete numeric token "${normalized}" at EOF`,
          removed: normalized,
        });
        i = end - 1;
        break;
      }

      out.push(normalized);
      if (stack.length > 0) {
        const top = stack[stack.length - 1];
        top.expecting = "comma_or_close";
        top.lastCommitIndex = out.length;
      }
      i = end - 1;
      continue;
    }

    // Ignore unexpected stray character outside strings
    operations.push({
      type: "STRIP_CONTROL_CHARS",
      offset: i,
      detail: `Skipped unexpected character "${ch}"`,
      removed: ch,
    });
  }

  // Strip trailing prose if root closed before end of input
  if (rootClosedAt !== -1 && rootClosedAt < input.length - 1) {
    const trailing = input.slice(rootClosedAt + 1).trim();
    if (trailing.length > 0) {
      operations.push({
        type: "STRIP_SUFFIX",
        offset: rootClosedAt + 1,
        detail: `Trimmed ${trailing.length} trailing non-JSON characters`,
        removed: trailing.slice(0, 80),
      });
    }
  }

  // Handle EOF truncation inside an active string or incomplete object entry
  if (inString) {
    if (currentStringIsKey && stack.length > 0) {
      const top = stack[stack.length - 1];
      const dropped = out.slice(top.lastCommitIndex).join("");
      out.length = top.lastCommitIndex;
      operations.push({
        type: "DROP_DANGLING_KEY",
        offset: currentStringStartOut,
        detail: "Dropped truncated object key at EOF",
        removed: dropped.trim(),
      });
    } else {
      out.push('"');
      operations.push({
        type: "CLOSE_STRING",
        offset: input.length,
        detail: "Closed unterminated string literal at EOF",
        inserted: '"',
      });
      if (stack.length > 0) {
        stack[stack.length - 1].expecting = "comma_or_close";
        stack[stack.length - 1].lastCommitIndex = out.length;
      }
    }
  }

  // Trim any trailing dangling key/colon or comma in the top active frame
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.lastCommitIndex < out.length) {
      const tail = out.slice(top.lastCommitIndex).join("").trim();
      if (tail.length > 0) {
        out.length = top.lastCommitIndex;
        operations.push({
          type: tail.includes(":") || top.opener === "{" ? "DROP_DANGLING_KEY" : "DROP_TRAILING_COMMA",
          offset: input.length,
          detail: `Trimmed incomplete trailing fragment "${tail.slice(0, 48)}"`,
          removed: tail,
        });
      }
    }
    const closer = top.opener === "{" ? "}" : "]";
    out.push(closer);
    operations.push({
      type: "CLOSE_DELIMITER",
      offset: input.length,
      detail: `Closed unclosed "${top.opener}" with "${closer}"`,
      inserted: closer,
    });
    stack.pop();
    if (stack.length > 0) {
      stack[stack.length - 1].lastCommitIndex = out.length;
    }
  }

  const repairedText = out.join("");
  try {
    const parsed = JSON.parse(repairedText);
    return {
      originalText: rawText,
      repairedText,
      astRepaired: operations.length > 0,
      parseSuccess: true,
      parsed,
      operations,
      durationMs: Math.max(0.01, nowHighResMs() - startTime),
    };
  } catch (err) {
    return {
      originalText: rawText,
      repairedText,
      astRepaired: operations.length > 0,
      parseSuccess: false,
      parsed: undefined,
      operations,
      parseError: err instanceof Error ? err.message : String(err),
      durationMs: Math.max(0.01, nowHighResMs() - startTime),
    };
  }
}
