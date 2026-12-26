package backend

import (
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"runtime"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

// wsLocalTerminal provides a built-in Local Shell (PowerShell / CMD / WSL on Windows; bash/sh on Linux/macOS)
// over WebSocket, compatible with xterm.js.
func (h *handler) wsLocalTerminal(c *gin.Context) {
	shellType := strings.ToLower(strings.TrimSpace(c.DefaultQuery("shell", "default")))

	ws, err := h.upgradeWS(c)
	if err != nil {
		return
	}
	defer ws.Close()

	var cmd *exec.Cmd
	var label string
	if runtime.GOOS == "windows" {
		switch shellType {
		case "cmd":
			cmd = exec.Command("cmd.exe")
			label = "Windows CMD"
		case "wsl":
			cmd = exec.Command("wsl.exe")
			label = "Windows WSL"
		default:
			cmd = exec.Command("powershell.exe", "-NoLogo", "-NoExit")
			label = "Windows PowerShell"
		}
	} else {
		switch shellType {
		case "zsh":
			cmd = exec.Command("zsh")
			label = "Zsh"
		case "sh":
			cmd = exec.Command("sh")
			label = "POSIX sh"
		default:
			cmd = exec.Command("bash")
			label = "Bash"
		}
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte("Failed to open stdin: "+err.Error()+"\r\n"))
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return
	}

	if err := cmd.Start(); err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte("Failed to start "+label+": "+err.Error()+"\r\n"))
		return
	}
	waitDone := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(waitDone)
		_ = ws.Close()
	}()
	defer func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		<-waitDone
	}()

	var writeMu sync.Mutex
	sendWS := func(data []byte) {
		writeMu.Lock()
		defer writeMu.Unlock()
		// Normalize LF to CRLF for xterm.js on Windows pipes
		normalized := strings.ReplaceAll(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n", "\r\n")
		_ = ws.WriteMessage(websocket.TextMessage, []byte(normalized))
	}

	sendWS([]byte(fmt.Sprintf("\x1b[32m[Local Terminal · %s 已就绪]\x1b[0m\r\n", label)))

	pump := func(r io.Reader) {
		buf := make([]byte, 4096)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				sendWS(buf[:n])
			}
			if err != nil {
				return
			}
		}
	}
	go pump(stdout)
	go pump(stderr)

	var lineBuf strings.Builder
	for {
		_, payload, err := ws.ReadMessage()
		if err != nil {
			break
		}
		var input string
		var msg wsTermMsg
		if json.Unmarshal(payload, &msg) == nil && msg.Type != "" {
			if msg.Type != "input" {
				continue
			}
			input = msg.Data
		} else {
			input = string(payload)
		}

		// Local pipe echo & line-buffered delivery for clean xterm editing on Windows pipes
		if runtime.GOOS == "windows" {
			for _, r := range input {
				switch r {
				case '\r', '\n':
					sendWS([]byte("\r\n"))
					_, _ = stdin.Write([]byte(lineBuf.String() + "\r\n"))
					lineBuf.Reset()
				case 0x7f, '\b':
					cur := lineBuf.String()
					if len(cur) > 0 {
						runes := []rune(cur)
						lineBuf.Reset()
						lineBuf.WriteString(string(runes[:len(runes)-1]))
						sendWS([]byte("\b \b"))
					}
				case 0x03: // Ctrl+C
					lineBuf.Reset()
					sendWS([]byte("^C\r\n"))
				default:
					if r >= 0x20 {
						lineBuf.WriteRune(r)
						sendWS([]byte(string(r)))
					}
				}
			}
		} else {
			_, _ = stdin.Write([]byte(input))
		}
	}
}
