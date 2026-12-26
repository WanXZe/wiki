package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"

	"personal-hub/backend/internal/db"
	"personal-hub/backend/internal/handler"
	"personal-hub/backend/internal/registry"
	"personal-hub/backend/pkg/config"
	"personal-hub/backend/pkg/core"
	"personal-hub/backend/pkg/middleware"
)

func main() {
	cfg := config.Load()

	conn, err := db.Init(cfg)
	if err != nil {
		log.Fatalf("init db failed: %v", err)
	}
	defer conn.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(gin.LoggerWithFormatter(func(param gin.LogFormatterParams) string {
		cleanPath := param.Path
		if idx := strings.Index(cleanPath, "?"); idx >= 0 {
			if q, err := url.ParseQuery(cleanPath[idx+1:]); err == nil {
				for _, sensitive := range []string{"token", "access_token", "jwt", "password", "secret", "key"} {
					if q.Has(sensitive) {
						q.Set(sensitive, "***")
					}
				}
				cleanPath = cleanPath[:idx+1] + q.Encode()
			}
		}
		return fmt.Sprintf("[GIN] %s | %3d | %13v | %15s | %-7s %q\n",
			param.TimeStamp.Format("2006/01/02 - 15:04:05"),
			param.StatusCode,
			param.Latency,
			param.ClientIP,
			param.Method,
			cleanPath,
		)
	}))
	r.Use(func(c *gin.Context) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Frame-Options", "SAMEORIGIN")
		c.Header("Referrer-Policy", "strict-origin-when-cross-origin")
		c.Next()
	})
	r.Use(cors.New(cors.Config{
		AllowOrigins:     cfg.AllowedOrigins,
		AllowMethods:     []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowHeaders:     []string{"Origin", "Content-Type", "Authorization"},
		ExposeHeaders:    []string{"Content-Length", "Content-Disposition"},
		AllowCredentials: true,
		MaxAge:           12 * time.Hour,
	}))

	globalHooks := &core.GlobalHookChain{}
	r.Use(globalHooks.Handler())

	authH := handler.NewAuthHandler(conn, cfg)

	api := r.Group("/api")
	api.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "time": time.Now().UTC()})
	})
	api.GET("/auth/config", authH.AuthConfig)
	api.POST("/auth/otp/send", middleware.RateLimitByIP(15, 15*time.Minute), middleware.OptionalAuth(cfg.JWTSecret, conn), authH.SendOTP)
	api.POST("/auth/login", middleware.RateLimitByIP(20, 5*time.Minute), authH.Login)
	api.POST("/auth/register", middleware.RateLimitByIP(10, 15*time.Minute), authH.Register)
	api.POST("/auth/reset-password", middleware.RateLimitByIP(10, 15*time.Minute), authH.ResetPasswordByOTP)

	pub := api.Group("")
	pub.Use(middleware.OptionalAuth(cfg.JWTSecret, conn))

	user := api.Group("")
	user.Use(middleware.RequireAuth(cfg.JWTSecret, conn))
	user.GET("/auth/me", authH.Me)
	user.POST("/auth/password", middleware.RateLimitByIP(10, 15*time.Minute), authH.ChangePassword)
	user.POST("/auth/email", middleware.RateLimitByIP(10, 15*time.Minute), authH.BindEmail)

	admin := api.Group("")
	admin.Use(middleware.RequireAuth(cfg.JWTSecret, conn), middleware.RequireAdmin())
	admin.GET("/admin/users", authH.ListUsers)
	admin.PATCH("/admin/users/:id/status", authH.UpdateUserStatus)
	admin.PATCH("/admin/users/:id/password", authH.AdminResetPassword)
	admin.DELETE("/admin/users/:id", authH.AdminDeleteUser)

	// Automatically mount all discovered modules from modules/*/backend
	app := &core.App{
		Ctx:         ctx,
		DB:          conn,
		Config:      cfg,
		API:         api,
		Public:      pub,
		User:        user,
		Admin:       admin,
		GlobalHooks: globalHooks,
	}
	if err := registry.RegisterAll(app); err != nil {
		log.Fatalf("register modules failed: %v", err)
	}

	srv := &http.Server{
		Addr:              cfg.BindAddr + ":" + cfg.Port,
		Handler:           r,
		ReadHeaderTimeout: 15 * time.Second,
	}

	go func() {
		log.Printf("Personal Hub Go backend listening on http://localhost:%s (default admin: %s)", cfg.Port, cfg.AdminUsername)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server error: %v", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	cancel()

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = srv.Shutdown(shutdownCtx)
}
