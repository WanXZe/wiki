package otp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClientSendAndVerifyProtocol(t *testing.T) {
	const testKey = "otp_test_secret_key"
	var gotSendAuth, gotVerifyAuth string
	var gotSendBody, gotVerifyBody map[string]string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		switch r.URL.Path {
		case "/v1/otp/send":
			gotSendAuth = r.Header.Get("Authorization")
			_ = json.NewDecoder(r.Body).Decode(&gotSendBody)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
		case "/v1/otp/verify":
			gotVerifyAuth = r.Header.Get("Authorization")
			_ = json.NewDecoder(r.Body).Decode(&gotVerifyBody)
			w.Header().Set("Content-Type", "application/json")
			if gotVerifyBody["code"] == "123456" {
				_, _ = w.Write([]byte(`{"valid":true}`))
			} else {
				_, _ = w.Write([]byte(`{"valid":false}`))
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := NewClient(srv.URL, testKey)
	if !client.Enabled() {
		t.Fatal("expected client to be enabled")
	}

	ctx := context.Background()
	sec, err := client.Send(ctx, "User@Example.COM", PurposeRegister)
	if err != nil {
		t.Fatalf("Send failed: %v", err)
	}
	if sec != 60 {
		t.Fatalf("expected 60s cooldown, got %d", sec)
	}
	if gotSendAuth != "Bearer "+testKey {
		t.Fatalf("unexpected send auth header: %q", gotSendAuth)
	}
	if gotSendBody["email"] != "user@example.com" || gotSendBody["purpose"] != "register" {
		t.Fatalf("unexpected send payload: %+v", gotSendBody)
	}

	// Second send within cooldown must fail with ErrCooldown
	if _, err := client.Send(ctx, "user@example.com", PurposeRegister); err != ErrCooldown {
		t.Fatalf("expected ErrCooldown, got %v", err)
	}

	// Verify wrong code -> valid=false
	valid, err := client.Verify(ctx, "user@example.com", PurposeRegister, "000000")
	if err != nil || valid {
		t.Fatalf("expected valid=false err=nil, got valid=%v err=%v", valid, err)
	}

	// Verify right code -> valid=true
	valid, err = client.Verify(ctx, "user@example.com", PurposeRegister, "123456")
	if err != nil || !valid {
		t.Fatalf("expected valid=true err=nil, got valid=%v err=%v", valid, err)
	}
	if gotVerifyAuth != "Bearer "+testKey {
		t.Fatalf("unexpected verify auth header: %q", gotVerifyAuth)
	}
	if gotVerifyBody["email"] != "user@example.com" || gotVerifyBody["purpose"] != "register" || gotVerifyBody["code"] != "123456" {
		t.Fatalf("unexpected verify payload: %+v", gotVerifyBody)
	}
}
