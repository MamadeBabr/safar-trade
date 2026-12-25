package service

import (
	"testing"
)

func TestIsCrossed(t *testing.T) {
	tests := []struct {
		name      string
		cond      string
		prev      float64
		curr      float64
		target    float64
		wantCross bool
	}{
		{"cross up triggers cross", "cross", 49900, 50050, 50000, true},
		{"cross down triggers cross", "cross", 50100, 49950, 50000, true},
		{"exact touch up triggers above", "above", 49900, 50000, 50000, true},
		{"move down does not trigger above", "above", 50100, 49900, 50000, false},
		{"move down triggers below", "below", 50100, 49900, 50000, true},
		{"move up does not trigger below", "below", 49900, 50100, 50000, false},
		{"staying above does not re-trigger", "above", 50100, 50200, 50000, false},
		{"no baseline prev=0 does not trigger", "cross", 0, 50000, 50000, false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := isCrossed(tc.cond, tc.prev, tc.curr, tc.target)
			if got != tc.wantCross {
				t.Fatalf("isCrossed(%q, %v, %v, %v) = %v, want %v", tc.cond, tc.prev, tc.curr, tc.target, got, tc.wantCross)
			}
		})
	}
}
