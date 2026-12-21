package tests

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/discovery"
)

type roundTripFunc func(req *http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func mockDirectoryHTTPClient(calls *int32) *http.Client {
	return &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			atomic.AddInt32(calls, 1)
			payload := `{
				"result": [
					{
						"company": "MockBroker Ltd",
						"results": [
							{
								"name": "MockBroker-Demo",
								"site": "https://mockbroker.test",
								"is_demo": true,
								"access": ["93.184.216.34:443", "10.224.4.55:443"]
							},
							{
								"name": "MockBroker-Live",
								"site": "https://mockbroker.test",
								"is_demo": false,
								"access": ["93.184.216.35:443"]
							}
						]
					}
				]
			}`
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(payload)),
			}, nil
		}),
	}
}

func TestCleanQueryValidation(t *testing.T) {
	tooLong := strings.Repeat("a", discovery.MaxQueryLength+1)
	cases := []struct {
		name        string
		input       string
		expectedErr error
	}{
		{"empty query", "", discovery.ErrQueryTooShort},
		{"single char", "a", discovery.ErrQueryTooShort},
		{"spaces only", "   ", discovery.ErrQueryTooShort},
		{"too long query", tooLong, discovery.ErrQueryTooLong},
		{"valid query", "Exness", nil},
		{"valid with spaces", "  FTMO  ", nil},
		{"script tag injection", "<script>alert(1)</script>", discovery.ErrInvalidQuery},
		{"shell injection characters", "exness; rm -rf /", discovery.ErrInvalidQuery},
		{"newline characters", "exness\nbreak", discovery.ErrInvalidQuery},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cleaned, err := discovery.CleanQuery(tc.input)
			if tc.expectedErr != nil {
				if !errors.Is(err, tc.expectedErr) {
					t.Fatalf("expected error %v, got %v", tc.expectedErr, err)
				}
			} else {
				if err != nil {
					t.Fatalf("unexpected error for %q: %v", tc.input, err)
				}
				if cleaned == "" {
					t.Fatalf("expected non-empty cleaned query")
				}
			}
		})
	}
}

func TestDiscoveryCacheHitMissExpirationAndLRUEviction(t *testing.T) {
	var upstreamCalls int32
	client := mockDirectoryHTTPClient(&upstreamCalls)

	now := time.Unix(1700000000, 0)
	svc := discovery.NewServiceWithConfig(10*time.Minute, 2, client)
	svc.SetClockForTesting(func() time.Time { return now })

	ctx := context.Background()

	// 1. Cache miss -> queries upstream
	res1, err := svc.SearchBrokers(ctx, "Alpha")
	if err != nil {
		t.Fatalf("search Alpha failed: %v", err)
	}
	if res1.Cached {
		t.Fatalf("expected cache miss on first Alpha query")
	}
	if atomic.LoadInt32(&upstreamCalls) != 1 {
		t.Fatalf("expected 1 upstream HTTP call, got %d", upstreamCalls)
	}

	// 2. Cache hit -> no upstream HTTP call
	res1Hit, err := svc.SearchBrokers(ctx, "alpha")
	if err != nil {
		t.Fatalf("search alpha hit failed: %v", err)
	}
	if !res1Hit.Cached {
		t.Fatalf("expected cache hit on repeated query")
	}
	if atomic.LoadInt32(&upstreamCalls) != 1 {
		t.Fatalf("expected still 1 upstream HTTP call on cache hit, got %d", upstreamCalls)
	}

	// 3. Fill second slot ("Beta"), then touch "Alpha" to make "Beta" LRU
	if _, err := svc.SearchBrokers(ctx, "Beta"); err != nil {
		t.Fatalf("search Beta failed: %v", err)
	}
	if svc.CachedCount() != 2 {
		t.Fatalf("expected CachedCount=2, got %d", svc.CachedCount())
	}
	if _, err := svc.SearchBrokers(ctx, "Alpha"); err != nil {
		t.Fatalf("touch Alpha failed: %v", err)
	}

	// 4. Insert 3rd query ("Gamma") -> must evict LRU ("Beta"), keeping count <= 2
	if _, err := svc.SearchBrokers(ctx, "Gamma"); err != nil {
		t.Fatalf("search Gamma failed: %v", err)
	}
	if svc.CachedCount() != 2 {
		t.Fatalf("expected CachedCount bounded at 2, got %d", svc.CachedCount())
	}
	if svc.EvictionCount() != 1 {
		t.Fatalf("expected EvictionCount=1, got %d", svc.EvictionCount())
	}

	// Alpha should still be cached; Beta should miss
	alphaStillHit, _ := svc.SearchBrokers(ctx, "Alpha")
	if !alphaStillHit.Cached {
		t.Fatalf("expected Alpha to remain cached after Beta eviction")
	}
	betaMiss, err := svc.SearchBrokers(ctx, "Beta")
	if err != nil {
		t.Fatalf("search Beta after eviction failed: %v", err)
	}
	if betaMiss.Cached {
		t.Fatalf("expected Beta to be evicted from Service LRU queryCache (Cached=false)")
	}

	// 5. Advance clock past TTL -> expiration & explicit PruneExpired
	now = now.Add(11 * time.Minute)
	pruned := svc.PruneExpired()
	if pruned != 2 {
		t.Fatalf("expected 2 expired entries pruned, got %d", pruned)
	}
	if svc.CachedCount() != 0 {
		t.Fatalf("expected empty cache after TTL pruning, got %d", svc.CachedCount())
	}
}

func TestDiscoveryConcurrentAccess(t *testing.T) {
	var upstreamCalls int32
	client := mockDirectoryHTTPClient(&upstreamCalls)
	svc := discovery.NewServiceWithConfig(5*time.Minute, 4, client)

	queries := []string{"Exness", "MetaQuotes", "FTMO", "ICMarkets", "Pepperstone", "XMGlobal"}
	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			ctx := context.Background()
			for i := 0; i < 10; i++ {
				q := queries[(id+i)%len(queries)]
				res, err := svc.SearchBrokers(ctx, q)
				if err != nil || res == nil {
					t.Errorf("concurrent SearchBrokers(%s) failed: %v", q, err)
					return
				}
			}
		}(g)
	}
	wg.Wait()

	if svc.CachedCount() > 4 {
		t.Fatalf("cache exceeded maxEntries=4 under concurrency: %d", svc.CachedCount())
	}
}

func TestFindServerMocked(t *testing.T) {
	var calls int32
	svc := discovery.NewService(time.Minute, mockDirectoryHTTPClient(&calls))
	info, err := svc.FindServer(context.Background(), "MockBroker-Demo")
	if err != nil {
		t.Fatalf("FindServer failed: %v", err)
	}
	if info.Name != "MockBroker-Demo" || !info.IsDemo || info.AccessCount != 2 {
		t.Fatalf("unexpected FindServer output: %+v", info)
	}
}

// TestRealBrokerSearchConnectivity probes live MetaQuotes directory if external network is reachable.
func TestRealBrokerSearchConnectivity(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping live broker search test in short mode")
	}

	svc := discovery.NewService(24*time.Hour, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	res, err := svc.SearchBrokers(ctx, "MetaQuotes")
	if err != nil {
		t.Logf("Notice: live MetaQuotes directory query timed out or unreachable from container: %v", err)
		return
	}

	if res == nil || res.Count == 0 {
		t.Fatalf("expected non-empty MetaQuotes search result")
	}

	t.Logf("Live discovery succeeded: found %d brokers matching 'MetaQuotes'", res.Count)
	for _, b := range res.Brokers {
		t.Logf("Broker: %s (Total Servers: %d, Demo: %d, Live: %d)", b.Name, b.ServerCount, b.DemoCount, b.LiveCount)
	}
}
