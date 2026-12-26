package backend

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"personal-hub/backend/pkg/core"
)

// Register 在应用启动时由 backend/internal/registry/generated_modules.go 自动调用。
// 你可以在这里执行本模块的 SQLite 建表语句，并在 app.Public / app.Admin 下挂载接口。
func Register(app *core.App) error {
	app.Public.GET("/demo/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"module":  "demo",
			"message": "hello from modular Go backend",
		})
	})
	return nil
}
