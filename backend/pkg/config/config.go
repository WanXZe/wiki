package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	BindAddr        string
	Port            string
	DBPath          string
	JWTSecret       string
	AdminUsername   string
	AdminPassword   string
	AllowedOrigins  []string
	DisableRegister bool
	OTPBase         string
	OTPKey          string
}

func getEnv(key, fallback string) string {
	if val := strings.TrimSpace(os.Getenv(key)); val != "" {
		return val
	}
	return fallback
}

func loadOrCreateSecret(secretFile string) string {
	if data, err := os.ReadFile(secretFile); err == nil {
		if s := strings.TrimSpace(string(data)); len(s) >= 32 {
			return s
		}
	}
	_ = os.MkdirAll(filepath.Dir(secretFile), 0o755)
	buf := make([]byte, 32)
	_, _ = rand.Read(buf)
	secret := hex.EncodeToString(buf)
	_ = os.WriteFile(secretFile, []byte(secret), 0o600)
	return secret
}

func Load() *Config {
	port := getEnv("PORT", "8080")
	dbPath := getEnv("DB_PATH", filepath.Join("data", "hub.db"))
	jwtSecret := os.Getenv("JWT_SECRET")
	if jwtSecret == "" {
		// Deterministic dev fallback or persisted random secret in data dir
		jwtSecret = loadOrCreateSecret(filepath.Join(filepath.Dir(dbPath), ".jwt_secret"))
	}

	originsRaw := getEnv("ALLOWED_ORIGINS", "http://localhost:3001,http://127.0.0.1:3001")
	var origins []string
	for _, o := range strings.Split(originsRaw, ",") {
		if trimmed := strings.TrimSpace(o); trimmed != "" {
			origins = append(origins, trimmed)
		}
	}

	bindAddr := strings.TrimSpace(os.Getenv("BIND_ADDR"))
	disableReg := strings.EqualFold(strings.TrimSpace(os.Getenv("DISABLE_REGISTER")), "true") ||
		strings.TrimSpace(os.Getenv("DISABLE_REGISTER")) == "1"
	otpBase := strings.TrimRight(getEnv("OTP_BASE", "http://127.0.0.1:8025"), "/")
	otpKey := strings.TrimSpace(os.Getenv("OTP_KEY"))

	return &Config{
		BindAddr:        bindAddr,
		Port:            port,
		DBPath:          dbPath,
		JWTSecret:       jwtSecret,
		AdminUsername:   getEnv("ADMIN_USERNAME", "admin"),
		AdminPassword:   getEnv("ADMIN_PASSWORD", "admin123"),
		AllowedOrigins:  origins,
		DisableRegister: disableReg,
		OTPBase:         otpBase,
		OTPKey:          otpKey,
	}
}
