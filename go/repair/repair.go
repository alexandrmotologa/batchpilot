package repair

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
)

type Operation struct {
	Type   string `json:"type"`
	Offset int    `json:"offset"`
	Detail string `json:"detail"`
}

type Result struct {
	RepairedText string      `json:"repaired_text"`
	ASTRepaired  bool        `json:"ast_repaired"`
	ParseSuccess bool        `json:"parse_success"`
	Operations   []Operation `json:"operations"`
	Parsed       any         `json:"parsed,omitempty"`
}

type stackFrame struct {
	opener          byte
	expecting       string // key_or_close | colon | value | comma_or_close
	lastCommitIndex int
}

var fenceRe = regexp.MustCompile("(?i)```(?:json|json5|js|javascript)?\\s*\\r?\\n?")

func isWS(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r'
}

func isIdentByte(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '$'
}

func nextNonWS(s string, from int) byte {
	for i := from; i < len(s); i++ {
		if !isWS(s[i]) {
			return s[i]
		}
	}
	return 0
}

func stripFencesAndProse(raw string, ops *[]Operation) string {
	working := raw
	if loc := fenceRe.FindStringIndex(working); loc != nil {
		afterOpen := loc[1]
		closeIdx := strings.LastIndex(working, "```")
		if closeIdx > afterOpen {
			*ops = append(*ops, Operation{Type: "STRIP_FENCE", Offset: loc[0], Detail: "Stripped enclosing markdown fence"})
			working = working[afterOpen:closeIdx]
		} else {
			*ops = append(*ops, Operation{Type: "STRIP_FENCE", Offset: loc[0], Detail: "Stripped unclosed markdown fence"})
			working = working[afterOpen:]
		}
	}

	rootStart := -1
	for i := 0; i < len(working); i++ {
		if working[i] == '{' || working[i] == '[' {
			rootStart = i
			break
		}
	}
	if rootStart > 0 {
		if strings.TrimSpace(working[:rootStart]) != "" {
			*ops = append(*ops, Operation{Type: "STRIP_PREFIX", Offset: 0, Detail: "Trimmed leading non-JSON prefix"})
		}
		working = working[rootStart:]
	}
	return strings.TrimLeft(working, " \t\r\n")
}

// RepairJSON runs a deterministic O(|y|) single-pass AST scanner and stack closer.
func RepairJSON(raw string) Result {
	var parsed any
	if json.Unmarshal([]byte(raw), &parsed) == nil {
		return Result{
			RepairedText: raw,
			ASTRepaired:  false,
			ParseSuccess: true,
			Operations:   nil,
			Parsed:       parsed,
		}
	}

	var ops []Operation
	input := stripFencesAndProse(raw, &ops)
	if len(input) == 0 || (input[0] != '{' && input[0] != '[') {
		return Result{RepairedText: input, ASTRepaired: len(ops) > 0, ParseSuccess: false, Operations: ops}
	}

	var out bytes.Buffer
	var stack []stackFrame

	inString := false
	var stringQuote byte = '"'
	escaped := false
	currentStringIsKey := false
	rootClosedAt := -1

	trimOutTo := func(length int) {
		b := out.Bytes()
		if length <= len(b) {
			out.Reset()
			out.Write(b[:length])
		}
	}

	for i := 0; i < len(input); i++ {
		ch := input[i]

		if inString {
			if escaped {
				out.WriteByte(ch)
				escaped = false
				continue
			}
			if ch == '\\' {
				if i == len(input)-1 {
					ops = append(ops, Operation{Type: "CLOSE_STRING", Offset: i, Detail: "Dropped dangling trailing backslash"})
					break
				}
				out.WriteByte(ch)
				escaped = true
				continue
			}
			if ch == stringQuote {
				if stringQuote == '"' {
					nextCh := nextNonWS(input, i+1)
					validFollower := false
					if currentStringIsKey {
						validFollower = nextCh == ':' || nextCh == 0
					} else {
						validFollower = nextCh == ',' || nextCh == '}' || nextCh == ']' || nextCh == 0
					}
					if !validFollower {
						out.WriteString(`\"`)
						ops = append(ops, Operation{Type: "ESCAPE_INTERIOR_QUOTE", Offset: i, Detail: "Escaped interior double quote"})
						continue
					}
				}
				out.WriteByte('"')
				inString = false
				if len(stack) > 0 {
					top := &stack[len(stack)-1]
					if top.opener == '{' && currentStringIsKey {
						top.expecting = "colon"
					} else {
						top.expecting = "comma_or_close"
						top.lastCommitIndex = out.Len()
					}
				}
				continue
			}
			if ch == '\n' {
				out.WriteString(`\n`)
				continue
			}
			if ch == '\r' {
				out.WriteString(`\r`)
				continue
			}
			out.WriteByte(ch)
			continue
		}

		if isWS(ch) {
			out.WriteByte(ch)
			continue
		}

		if ch == '{' || ch == '[' {
			if len(stack) > 0 {
				top := &stack[len(stack)-1]
				if top.opener == '{' && top.expecting == "comma_or_close" {
					out.WriteByte(',')
				}
			}
			out.WriteByte(ch)
			exp := "value"
			if ch == '{' {
				exp = "key_or_close"
			}
			stack = append(stack, stackFrame{opener: ch, expecting: exp, lastCommitIndex: out.Len()})
			continue
		}

		if ch == '}' || ch == ']' {
			if len(stack) > 0 {
				top := &stack[len(stack)-1]
				if top.lastCommitIndex < out.Len() {
					tail := strings.TrimSpace(string(out.Bytes()[top.lastCommitIndex:]))
					if strings.HasPrefix(tail, ",") || (top.opener == '{' && (top.expecting == "colon" || top.expecting == "value")) {
						trimOutTo(top.lastCommitIndex)
						ops = append(ops, Operation{Type: "DROP_TRAILING_COMMA", Offset: i, Detail: "Trimmed trailing fragment before closing delimiter"})
					}
				}
				expected := byte('}')
				if top.opener == '[' {
					expected = ']'
				}
				out.WriteByte(expected)
				stack = stack[:len(stack)-1]
				if len(stack) > 0 {
					parent := &stack[len(stack)-1]
					parent.expecting = "comma_or_close"
					parent.lastCommitIndex = out.Len()
				} else {
					rootClosedAt = i
					break
				}
			}
			continue
		}

		if ch == '"' || ch == '\'' {
			if ch == '\'' {
				ops = append(ops, Operation{Type: "NORMALIZE_QUOTE", Offset: i, Detail: "Normalized single quote to double quote"})
			}
			currentStringIsKey = false
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				if top.opener == '{' && (top.expecting == "key_or_close" || top.expecting == "comma_or_close") {
					currentStringIsKey = true
				}
			}
			inString = true
			stringQuote = ch
			out.WriteByte('"')
			continue
		}

		if ch == ':' {
			out.WriteByte(':')
			if len(stack) > 0 && stack[len(stack)-1].opener == '{' {
				stack[len(stack)-1].expecting = "value"
			}
			continue
		}

		if ch == ',' {
			out.WriteByte(',')
			if len(stack) > 0 {
				top := &stack[len(stack)-1]
				if top.opener == '{' {
					top.expecting = "key_or_close"
				} else {
					top.expecting = "value"
				}
			}
			continue
		}

		if isIdentByte(ch) || ch == '-' {
			end := i + 1
			for end < len(input) && (isIdentByte(input[end]) || input[end] == '.' || input[end] == '+' || input[end] == '-') {
				if (input[end] == '+' || input[end] == '-') && input[end-1] != 'e' && input[end-1] != 'E' {
					break
				}
				end++
			}
			tok := input[i:end]
			switch tok {
			case "True":
				tok = "true"
				ops = append(ops, Operation{Type: "NORMALIZE_LITERAL", Offset: i, Detail: "Converted True to true"})
			case "False":
				tok = "false"
				ops = append(ops, Operation{Type: "NORMALIZE_LITERAL", Offset: i, Detail: "Converted False to false"})
			case "None", "NaN", "Infinity", "-Infinity":
				tok = "null"
				ops = append(ops, Operation{Type: "NORMALIZE_LITERAL", Offset: i, Detail: "Converted non-JSON literal to null"})
			}
			out.WriteString(tok)
			if len(stack) > 0 {
				top := &stack[len(stack)-1]
				top.expecting = "comma_or_close"
				top.lastCommitIndex = out.Len()
			}
			i = end - 1
			continue
		}
	}

	if rootClosedAt != -1 && rootClosedAt < len(input)-1 {
		if strings.TrimSpace(input[rootClosedAt+1:]) != "" {
			ops = append(ops, Operation{Type: "STRIP_SUFFIX", Offset: rootClosedAt + 1, Detail: "Trimmed trailing non-JSON text"})
		}
	}

	if inString {
		if currentStringIsKey && len(stack) > 0 {
			trimOutTo(stack[len(stack)-1].lastCommitIndex)
			ops = append(ops, Operation{Type: "DROP_DANGLING_KEY", Offset: out.Len(), Detail: "Dropped truncated object key at EOF"})
		} else {
			out.WriteByte('"')
			ops = append(ops, Operation{Type: "CLOSE_STRING", Offset: len(input), Detail: "Closed unterminated string literal"})
			if len(stack) > 0 {
				stack[len(stack)-1].expecting = "comma_or_close"
				stack[len(stack)-1].lastCommitIndex = out.Len()
			}
		}
	}

	for len(stack) > 0 {
		top := stack[len(stack)-1]
		if top.lastCommitIndex < out.Len() {
			tail := strings.TrimSpace(string(out.Bytes()[top.lastCommitIndex:]))
			if tail != "" {
				trimOutTo(top.lastCommitIndex)
				ops = append(ops, Operation{Type: "DROP_DANGLING_KEY", Offset: len(input), Detail: "Trimmed incomplete trailing fragment"})
			}
		}
		closer := byte('}')
		if top.opener == '[' {
			closer = ']'
		}
		out.WriteByte(closer)
		ops = append(ops, Operation{Type: "CLOSE_DELIMITER", Offset: len(input), Detail: "Closed unclosed delimiter"})
		stack = stack[:len(stack)-1]
		if len(stack) > 0 {
			stack[len(stack)-1].lastCommitIndex = out.Len()
		}
	}

	repairedText := out.String()
	ok := json.Unmarshal([]byte(repairedText), &parsed) == nil
	return Result{
		RepairedText: repairedText,
		ASTRepaired:  len(ops) > 0,
		ParseSuccess: ok,
		Operations:   ops,
		Parsed:       parsed,
	}
}
