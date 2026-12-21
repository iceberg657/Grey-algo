package discovery

import (
	"container/list"
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/models"
)

const (
	DefaultMaxCacheEntries = 256
	MaxQueryLength         = 80
)

var (
	ErrQueryTooShort   = errors.New("search query must be at least 2 characters long")
	ErrQueryTooLong    = errors.New("search query exceeds maximum length")
	ErrInvalidQuery    = errors.New("search query contains invalid characters")
	ErrDiscoveryFailed = errors.New("all MetaTrader discovery directories failed or returned unavailable")
	ErrServerNotFound  = errors.New("requested MT5 server was not found in directory")
)

// Service manages broker discovery and bounded LRU+TTL access point caching.
type Service struct {
	cache      *mtapi.DirectoryCache
	httpClient *http.Client

	mu         sync.Mutex
	queryCache map[string]*list.Element
	lruList    *list.List // front = most recently used, back = least recently used
	maxEntries int
	cacheTTL   time.Duration
	nowFunc    func() time.Time
	evictions  uint64
}

type cachedQueryEntry struct {
	key       string
	result    models.BrokerSearchResult
	expiresAt time.Time
}

// NewService creates a new discovery service with default bounded cache size.
func NewService(ttl time.Duration, client *http.Client) *Service {
	return NewServiceWithConfig(ttl, DefaultMaxCacheEntries, client)
}

// NewServiceWithConfig creates a discovery service with explicit TTL and maximum query cache entries.
func NewServiceWithConfig(ttl time.Duration, maxEntries int, client *http.Client) *Service {
	if client == nil {
		client = &http.Client{
			Timeout: 12 * time.Second,
		}
	}
	if ttl <= 0 {
		ttl = 24 * time.Hour
	}
	if maxEntries <= 0 {
		maxEntries = DefaultMaxCacheEntries
	}
	return &Service{
		cache:      mtapi.NewDirectoryCache(ttl),
		httpClient: client,
		queryCache: make(map[string]*list.Element, maxEntries),
		lruList:    list.New(),
		maxEntries: maxEntries,
		cacheTTL:   ttl,
		nowFunc:    time.Now,
	}
}

// SetClockForTesting overrides time.Now deterministically for TTL/expiration tests.
func (s *Service) SetClockForTesting(nowFn func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if nowFn == nil {
		s.nowFunc = time.Now
		return
	}
	s.nowFunc = nowFn
}

// CleanQuery validates and normalizes a search query.
func CleanQuery(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) < 2 {
		return "", ErrQueryTooShort
	}
	if len(trimmed) > MaxQueryLength {
		return "", ErrQueryTooLong
	}
	// Sanitize against dangerous command/script injection characters
	if strings.ContainsAny(trimmed, "<>{}\"\\`$;\n\r\t") {
		return "", ErrInvalidQuery
	}
	return trimmed, nil
}

// SearchBrokers queries MetaQuotes, mt5.mtapi.io, and mirror directories for matching brokers and servers.
func (s *Service) SearchBrokers(ctx context.Context, rawQuery string) (*models.BrokerSearchResult, error) {
	query, err := CleanQuery(rawQuery)
	if err != nil {
		return nil, err
	}

	normKey := strings.ToLower(query)

	// Check bounded LRU+TTL cache safely under mutex
	if cached, hit := s.getCached(normKey); hit {
		cached.Cached = true
		return &cached, nil
	}

	// Query mtapi directory cache
	companies, err := s.cache.SearchServers(ctx, query, s.httpClient)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrDiscoveryFailed, err)
	}

	brokerCompanies := make([]models.BrokerCompany, 0, len(companies))
	for _, c := range companies {
		compName := strings.TrimSpace(c.Company)
		if compName == "" {
			continue
		}

		servers := make([]models.ServerDetails, 0, len(c.Results))
		demoCount := 0
		liveCount := 0

		for _, srv := range c.Results {
			srvName := strings.TrimSpace(srv.Name)
			if srvName == "" {
				continue
			}

			accessPoints := make([]string, len(srv.Access))
			copy(accessPoints, srv.Access)

			if srv.IsDemo {
				demoCount++
			} else {
				liveCount++
			}

			servers = append(servers, models.ServerDetails{
				Name:         srvName,
				Company:      srv.Company,
				Site:         srv.Site,
				IsDemo:       srv.IsDemo,
				AccessPoints: accessPoints,
				AccessCount:  len(accessPoints),
			})
		}

		brokerCompanies = append(brokerCompanies, models.BrokerCompany{
			Name:        compName,
			ServerCount: len(servers),
			DemoCount:   demoCount,
			LiveCount:   liveCount,
			Servers:     servers,
		})
	}

	now := s.currentTime()
	result := models.BrokerSearchResult{
		Query:     query,
		Timestamp: now.UnixMilli(),
		Count:     len(brokerCompanies),
		Cached:    false,
		Brokers:   brokerCompanies,
	}

	s.putCached(normKey, result, now)
	return &result, nil
}

func (s *Service) currentTime() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc()
	}
	return time.Now()
}

func (s *Service) getCached(key string) (models.BrokerSearchResult, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	elem, ok := s.queryCache[key]
	if !ok {
		return models.BrokerSearchResult{}, false
	}

	entry := elem.Value.(*cachedQueryEntry)
	now := s.currentTime()
	if !now.Before(entry.expiresAt) {
		s.removeElementLocked(elem)
		return models.BrokerSearchResult{}, false
	}

	s.lruList.MoveToFront(elem)
	return cloneSearchResult(entry.result), true
}

func (s *Service) putCached(key string, res models.BrokerSearchResult, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.pruneExpiredLocked(now)

	stored := cloneSearchResult(res)
	if elem, ok := s.queryCache[key]; ok {
		entry := elem.Value.(*cachedQueryEntry)
		entry.result = stored
		entry.expiresAt = now.Add(s.cacheTTL)
		s.lruList.MoveToFront(elem)
		return
	}

	for s.lruList.Len() >= s.maxEntries {
		oldest := s.lruList.Back()
		if oldest == nil {
			break
		}
		s.removeElementLocked(oldest)
		s.evictions++
	}

	entry := &cachedQueryEntry{
		key:       key,
		result:    stored,
		expiresAt: now.Add(s.cacheTTL),
	}
	elem := s.lruList.PushFront(entry)
	s.queryCache[key] = elem
}

func (s *Service) pruneExpiredLocked(now time.Time) int {
	removed := 0
	for elem := s.lruList.Back(); elem != nil; {
		prev := elem.Prev()
		entry := elem.Value.(*cachedQueryEntry)
		if !now.Before(entry.expiresAt) {
			s.removeElementLocked(elem)
			removed++
		}
		elem = prev
	}
	return removed
}

func (s *Service) removeElementLocked(elem *list.Element) {
	entry := elem.Value.(*cachedQueryEntry)
	delete(s.queryCache, entry.key)
	s.lruList.Remove(elem)
}

// PruneExpired explicitly cleans expired entries from the query cache and returns the count removed.
func (s *Service) PruneExpired() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pruneExpiredLocked(s.currentTime())
}

// EvictionCount returns the number of entries evicted due to capacity bounds.
func (s *Service) EvictionCount() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.evictions
}

func cloneSearchResult(in models.BrokerSearchResult) models.BrokerSearchResult {
	out := in
	out.Brokers = make([]models.BrokerCompany, len(in.Brokers))
	for i, b := range in.Brokers {
		bc := b
		bc.Servers = make([]models.ServerDetails, len(b.Servers))
		for j, srv := range b.Servers {
			sd := srv
			sd.AccessPoints = make([]string, len(srv.AccessPoints))
			copy(sd.AccessPoints, srv.AccessPoints)
			bc.Servers[j] = sd
		}
		out.Brokers[i] = bc
	}
	return out
}

// FindServer searches for a specific server name (e.g. "Exness-MT5Trial17") and returns its access points.
func (s *Service) FindServer(ctx context.Context, serverName string) (*models.ServerDetails, error) {
	cleanName := strings.TrimSpace(serverName)
	if cleanName == "" || len(cleanName) > 120 {
		return nil, errors.New("valid server name is required")
	}

	info, err := s.cache.FindServer(ctx, cleanName, s.httpClient)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrServerNotFound, err)
	}
	if info == nil {
		return nil, ErrServerNotFound
	}

	access := make([]string, len(info.Access))
	copy(access, info.Access)

	return &models.ServerDetails{
		Name:         info.Name,
		Company:      info.Company,
		Site:         info.Site,
		IsDemo:       info.IsDemo,
		AccessPoints: access,
		AccessCount:  len(access),
	}, nil
}

// GetDirectoryCache returns the underlying mtapi.DirectoryCache for dialing sessions.
func (s *Service) GetDirectoryCache() *mtapi.DirectoryCache {
	return s.cache
}

// CachedCount returns the number of active queries currently stored in the memory cache.
func (s *Service) CachedCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queryCache)
}
