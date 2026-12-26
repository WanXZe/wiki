package middleware

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type rateBucket struct {
	hits []time.Time
}

// RateLimitByIP enforces a sliding-window maxRequests per window duration per client IP.
func RateLimitByIP(maxRequests int, window time.Duration) gin.HandlerFunc {
	var mu sync.Mutex
	buckets := make(map[string]*rateBucket)

	// Periodic cleanup of expired buckets
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for range ticker.C {
			cutoff := time.Now().Add(-window)
			mu.Lock()
			for ip, b := range buckets {
				kept := b.hits[:0]
				for _, t := range b.hits {
					if t.After(cutoff) {
						kept = append(kept, t)
					}
				}
				if len(kept) == 0 {
					delete(buckets, ip)
				} else {
					b.hits = kept
				}
			}
			mu.Unlock()
		}
	}()

	return func(c *gin.Context) {
		ip := TrustedClientIP(c)
		now := time.Now()
		cutoff := now.Add(-window)

		mu.Lock()
		b, ok := buckets[ip]
		if !ok {
			b = &rateBucket{}
			buckets[ip] = b
		}
		kept := b.hits[:0]
		for _, t := range b.hits {
			if t.After(cutoff) {
				kept = append(kept, t)
			}
		}
		if len(kept) >= maxRequests {
			b.hits = kept
			mu.Unlock()
			c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
				"error": "请求过于频繁，请稍后再试",
			})
			return
		}
		b.hits = append(kept, now)
		mu.Unlock()
		c.Next()
	}
}

// TrustedClientIP only trusts X-Real-IP / X-Forwarded-For when the direct TCP peer
// is a loopback or private reverse proxy (e.g. local Nginx / Caddy / Docker gateway).
func TrustedClientIP(c *gin.Context) string {
	remoteHost, _, err := net.SplitHostPort(strings.TrimSpace(c.Request.RemoteAddr))
	if err != nil {
		remoteHost = strings.TrimSpace(c.Request.RemoteAddr)
	}
	remoteHost = strings.TrimPrefix(remoteHost, "::ffff:")
	peerIP := net.ParseIP(remoteHost)
	trustedProxy := peerIP != nil && (peerIP.IsLoopback() || peerIP.IsPrivate())

	if trustedProxy {
		for _, hdr := range []string{"CF-Connecting-IP", "X-Real-IP", "X-Forwarded-For"} {
			if raw := strings.TrimSpace(c.GetHeader(hdr)); raw != "" {
				first := strings.TrimSpace(strings.Split(raw, ",")[0])
				first = strings.TrimPrefix(first, "::ffff:")
				if net.ParseIP(first) != nil {
					if first == "::1" {
						return "127.0.0.1"
					}
					return first
				}
			}
		}
	}
	if remoteHost == "::1" || remoteHost == "" {
		return "127.0.0.1"
	}
	return remoteHost
}
