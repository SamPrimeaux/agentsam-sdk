package backoff

import (
	"context"
	"testing"
	"time"
)

func TestDelayGrowsAndCaps(t *testing.T) {
	p := Policy{Min: 100 * time.Millisecond, Max: 800 * time.Millisecond}
	for attempt, max := range []time.Duration{100, 200, 400, 800, 800, 800} {
		hi := max * time.Millisecond
		for i := 0; i < 50; i++ {
			if d := p.Delay(attempt); d > hi || d < hi/2 {
				t.Fatalf("attempt %d delay %s outside [%s,%s]", attempt, d, hi/2, hi)
			}
		}
	}
}

func TestDefaultAndSleep(t *testing.T) {
	p := Policy{}.Default()
	if p.Min != time.Second || p.Max != 60*time.Second || p.StableAfter != 30*time.Second {
		t.Fatalf("bad defaults %+v", p)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if Sleep(ctx, time.Hour) {
		t.Fatal("sleep must abort on cancelled ctx")
	}
}
