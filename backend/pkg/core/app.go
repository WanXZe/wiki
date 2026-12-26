package core

import (
	"context"
	"database/sql"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"

	"personal-hub/backend/pkg/config"
)

// ModuleVisibility controls both GitHub tracking and runtime access control.
//   - public:   uploaded to GitHub; accessible to all registered/authenticated site users.
//   - personal: uploaded to GitHub; accessible only to site administrators (role == "admin").
//   - private:  excluded from GitHub (.gitignore + pre-commit hook); accessible only to site administrators.
const (
	VisibilityPublic   = "public"
	VisibilityPersonal = "personal"
	VisibilityPrivate  = "private"
)

// GlobalHookChain lets any business module attach global Gin middleware
// (e.g. traffic logging, IP banning) without modifying the core server entrypoint.
type GlobalHookChain struct {
	mu    sync.RWMutex
	hooks []gin.HandlerFunc
}

func (g *GlobalHookChain) Add(fn gin.HandlerFunc) {
	if fn == nil {
		return
	}
	g.mu.Lock()
	g.hooks = append(g.hooks, fn)
	g.mu.Unlock()
}

func (g *GlobalHookChain) Handler() gin.HandlerFunc {
	return func(c *gin.Context) {
		g.mu.RLock()
		list := make([]gin.HandlerFunc, len(g.hooks))
		copy(list, g.hooks)
		g.mu.RUnlock()

		if len(list) == 0 {
			c.Next()
			return
		}
		for _, fn := range list {
			fn(c)
			if c.IsAborted() {
				return
			}
		}
	}
}

// App is passed to every module's Register(app) function so each module can
// initialize its own SQLite tables, mount public/user/admin routes, and start background jobs.
type App struct {
	Ctx         context.Context
	DB          *sql.DB
	Config      *config.Config
	API         *gin.RouterGroup // /api (no auth middleware)
	Public      *gin.RouterGroup // /api (optional auth middleware, knows current user if logged in)
	User        *gin.RouterGroup // /api (requires valid JWT for any logged-in user)
	Admin       *gin.RouterGroup // /api (requires valid JWT + role == "admin")
	GlobalHooks *GlobalHookChain
}

func (a *App) AddGlobalMiddleware(fn gin.HandlerFunc) {
	if a.GlobalHooks != nil {
		a.GlobalHooks.Add(fn)
	}
}

// ForVisibility returns a shallow copy of App whose router groups enforce the
// module's declared visibility policy at the backend boundary:
//   - private / personal: every router group (API, Public, User, Admin) is locked to Admin.
//   - public:             Public is upgraded to User so unauthenticated callers are rejected with 401
//                         (API remains available for static media tags like <img> and silent beacons).
func (a *App) ForVisibility(visibility string) *App {
	if a == nil {
		return nil
	}
	scoped := *a
	switch strings.ToLower(strings.TrimSpace(visibility)) {
	case VisibilityPrivate, VisibilityPersonal:
		scoped.API = a.Admin
		scoped.Public = a.Admin
		scoped.User = a.Admin
		scoped.Admin = a.Admin
	default:
		// public (default): registered/authenticated users only
		scoped.Public = a.User
	}
	return &scoped
}
