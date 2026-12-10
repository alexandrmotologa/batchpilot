package dedup

import "testing"

func TestDeduplicateCanonical(t *testing.T) {
	items := []RequestItem{
		{
			CustomID:     "row-1",
			Provider:     "openai",
			Model:        "gpt-4o-mini",
			SystemPrompt: "Classify ticket",
			UserInput:    "SSO   login  error 403",
		},
		{
			CustomID:     "row-2",
			Provider:     "openai",
			Model:        "gpt-4o-mini",
			SystemPrompt: "Classify ticket",
			UserInput:    "SSO login error 403",
		},
		{
			CustomID:     "row-3",
			Provider:     "openai",
			Model:        "gpt-4o-mini",
			SystemPrompt: "Classify ticket",
			UserInput:    "Billing invoice missing tax",
		},
	}

	res := Deduplicate(items)
	if res.UniqueCount != 2 {
		t.Fatalf("expected 2 unique items, got %d", res.UniqueCount)
	}
	if res.DuplicateHits != 1 {
		t.Fatalf("expected 1 duplicate hit, got %d", res.DuplicateHits)
	}
	if res.DuplicateToCanonical["row-2"] != "row-1" {
		t.Fatalf("expected row-2 to map to row-1, got %q", res.DuplicateToCanonical["row-2"])
	}
}
