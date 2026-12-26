package core

import (
	"context"
	"database/sql"
	"sync"

	"github.com/gin-gonic/gin"

	"personal-hub/backend/pkg/config"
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
