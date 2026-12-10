package repair

import "testing"

func TestRepairTruncatedAndFencedJSON(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{
			name: "markdown fence",
			raw:  "```json\n{\"ticket_id\":\"T1\",\"priority\":\"p1\"}\n```",
		},
		{
			name: "truncated dangling key",
			raw:  `Here is the output: {"ticket_id":"T2","confidence":0.95,"summary":`,
		},
		{
			name: "unterminated string and array",
			raw:  `{"items":[{"id":1,"name":"alpha"},{"id":2,"name":"bet`,
		},
		{
			name: "python literals and trailing comma",
			raw:  `{"ok":True,"err":None,"items":[1,2,],}`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := RepairJSON(tc.raw)
			if !res.ParseSuccess {
				t.Fatalf("expected repair success for %s, got repaired=%q", tc.name, res.RepairedText)
			}
		})
	}
}
