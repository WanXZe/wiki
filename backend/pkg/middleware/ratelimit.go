package middleware

import (
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type rateBucket struct {
	hits []time.Time
}

const maxRateBuckets = 8192

// RateLimitByIP enforces a sliding-window maxRequests per window duration per client IP.
func RateLimitByIP(maxRequests int, window time.Duration) gin.HandlerFunc {
	var mu sync.Mutex
	buckets := make(map[string]*rateBucket)

	// Periodic cleanup of expired buckets
	go func() {
		ticker := time.NewTicker(2 * time.Minute)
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
		if len(buckets) > maxRateBuckets {
			for k, v := range buckets {
				if len(v.hits) == 0 || !v.hits[len(v.hits)-1].After(cutoff) {
					delete(buckets, k)
				}
			}
		}
		b, ok := buckets[ip]
		if !ok {
			if len(buckets) >= maxRateBuckets {
				mu.Unlock()
				c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
					"error": "请求过于频繁，请稍后再试",
				})
				return
			}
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

func isTrustedProxyIP(ip net.IP) bool {
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate())
}

// TrustedClientIP only trusts reverse-proxy headers when the direct TCP peer
// is a loopback or private reverse proxy (e.g. local Nginx / Caddy / Docker gateway).
//   - CF-Connecting-IP is only honored when TRUST_CF_HEADER=1/true (prevents spoofing when not behind Cloudflare).
//   - X-Real-IP (overwritten by Nginx) is preferred over X-Forwarded-For.
//   - X-Forwarded-For is parsed right-to-left, taking the rightmost non-proxy IP (prevents leftmost spoofing).
func TrustedClientIP(c *gin.Context) string {
	remoteHost, _, err := net.SplitHostPort(strings.TrimSpace(c.Request.RemoteAddr))
	if err != nil {
		remoteHost = strings.TrimSpace(c.Request.RemoteAddr)
	}
	remoteHost = strings.TrimPrefix(remoteHost, "::ffff:")
	peerIP := net.ParseIP(remoteHost)

	if isTrustedProxyIP(peerIP) {
		trustCF := strings.EqualFold(strings.TrimSpace(os.Getenv("TRUST_CF_HEADER")), "true") ||
			strings.TrimSpace(os.Getenv("TRUST_CF_HEADER")) == "1"
		if trustCF {
			if raw := strings.TrimSpace(c.GetHeader("CF-Connecting-IP")); raw != "" {
				first := strings.TrimPrefix(strings.TrimSpace(strings.Split(raw, ",")[0]), "::ffff:")
				if net.ParseIP(first) != nil {
					if first == "::1" {
						return "127.0.0.1"
					}
					return first
				}
			}
		}
		if raw := strings.TrimSpace(c.GetHeader("X-Real-IP")); raw != "" {
			clean := strings.TrimPrefix(raw, "::ffff:")
			if net.ParseIP(clean) != nil {
				if clean == "::1" {
					return "127.0.0.1"
				}
				return clean
			}
		}
		if raw := strings.TrimSpace(c.GetHeader("X-Forwarded-For")); raw != "" {
			parts := strings.Split(raw, ",")
			var fallback string
			for i := len(parts) - 1; i >= 0; i-- {
				cand := strings.TrimPrefix(strings.TrimSpace(parts[i]), "::ffff:")
				ip := net.ParseIP(cand)
				if ip == nil {
					continue
				}
				if cand == "::1" {
					cand = "127.0.0.1"
				}
				if fallback == "" {
					fallback = cand
				}
				if !isTrustedProxyIP(ip) {
					return cand
				}
			}
			if fallback != "" {
				return fallback
			}
		}
	}
	if remoteHost == "::1" || remoteHost == "" {
		return "127.0.0.1"
	}
	return remoteHost
}
