package dedup

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strings"
)

var (
	horizontalSpaceRe = regexp.MustCompile(`[ \t]+`)
	multiNewlineRe    = regexp.MustCompile(`\n{3,}`)
)

type RequestItem struct {
	CustomID     string  `json:"custom_id"`
	Provider     string  `json:"provider"`
	Model        string  `json:"model"`
	SystemPrompt string  `json:"system_prompt"`
	UserInput    string  `json:"user_input"`
	Temperature  float64 `json:"temperature"`
}

func NormalizePromptText(text string) string {
	s := strings.ReplaceAll(text, "\r\n", "\n")
	s = horizontalSpaceRe.ReplaceAllString(s, " ")
	s = multiNewlineRe.ReplaceAllString(s, "\n\n")
	return strings.TrimSpace(s)
}

func ComputeRequestHash(item RequestItem) string {
	canonical := struct {
		Model        string  `json:"model"`
		Provider     string  `json:"provider"`
		SystemPrompt string  `json:"systemPrompt"`
		Temperature  float64 `json:"temperature"`
		UserInput    string  `json:"userInput"`
	}{
		Model:        strings.TrimSpace(item.Model),
		Provider:     strings.TrimSpace(item.Provider),
		SystemPrompt: NormalizePromptText(item.SystemPrompt),
		Temperature:  item.Temperature,
		UserInput:    NormalizePromptText(item.UserInput),
	}
	payload, _ := json.Marshal(canonical)
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:])
}

type DedupSummary struct {
	UniqueItems          []RequestItem     `json:"unique_items"`
	DuplicateToCanonical map[string]string `json:"duplicate_to_canonical"`
	TotalSubmitted       int               `json:"total_submitted"`
	UniqueCount          int               `json:"unique_count"`
	DuplicateHits        int               `json:"duplicate_hits"`
}

func Deduplicate(items []RequestItem) DedupSummary {
	seen := make(map[string]string, len(items))
	dupMap := make(map[string]string)
	unique := make([]RequestItem, 0, len(items))

	for _, item := range items {
		hash := ComputeRequestHash(item)
		if canonicalID, ok := seen[hash]; ok {
			dupMap[item.CustomID] = canonicalID
			continue
		}
		seen[hash] = item.CustomID
		unique = append(unique, item)
	}

	return DedupSummary{
		UniqueItems:          unique,
		DuplicateToCanonical: dupMap,
		TotalSubmitted:       len(items),
		UniqueCount:          len(unique),
		DuplicateHits:        len(items) - len(unique),
	}
}
