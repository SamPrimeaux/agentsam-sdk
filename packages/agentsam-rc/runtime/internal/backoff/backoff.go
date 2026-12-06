// Package backoff is the one reconnect-pacing policy shared by every
// agentsamd transport (ssh tunnel, outbound relay).
package backoff

import (
	"context"
	"math/rand/v2"
	"time"
)

// Policy paces retries: exponential from Min to Max, jittered, and reset by
// the caller once a session stayed up for at least StableAfter.
type Policy struct {
	Min         time.Duration
	Max         time.Duration
	StableAfter time.Duration
}

// Default fills zero values with production pacing.
func (p Policy) Default() Policy {
	if p.Min <= 0 {
		p.Min = time.Second
	}
	if p.Max < p.Min {
		p.Max = 60 * time.Second
	}
	if p.StableAfter <= 0 {
		p.StableAfter = 30 * time.Second
	}
	return p
}

// Delay returns the wait before retry number attempt (0-based), in [d/2, d]
// so a fleet of daemons does not reconnect in lockstep.
func (p Policy) Delay(attempt int) time.Duration {
	d := p.Min
	for i := 0; i < attempt && d < p.Max; i++ {
		d *= 2
	}
	if d > p.Max {
		d = p.Max
	}
	half := d / 2
	return half + time.Duration(rand.Int64N(int64(half)+1))
}

// Sleep waits d or until ctx ends; it reports whether the full wait elapsed.
func Sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
