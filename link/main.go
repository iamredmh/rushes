// rushes-link: Rushes §45.2's link helper. It joins the user's own Tailscale account as "rushes-<computer>" through
// tsnet (so the Tailscale app isn't needed), and does three things:
//
//   - On the tailnet, port 46580, it answers the same user's other Rushes computers (filter.go): which desks this
//     computer has, start or stop one, and a stream into a desk that is running here (GET /desk/<port>, upgraded).
//     Desks are listed, started and stopped by Rushes itself (`rushes link host-desks|host-start|host-stop`), so this
//     program knows nothing about projects.
//   - On 127.0.0.1, it answers this computer's Rushes with a random token (control.json, 0600): status and sign-in,
//     the other computers, their desks, and forwards (a local port that streams into a desk over there).
//   - Nothing else. It keeps no project data; its Tailscale identity lives in --dir.
//
// Scarlet's apps/desktop/net/main.go (github.com/Forward-Future/scarlet, MIT) was the model, no code taken; see NOTICE.
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

// version is set at build time (-ldflags "-X main.version=0.26.0"); Rushes fetches the helper that matches it.
var version = "dev"

// LinkPort is where every Rushes computer listens inside the account.
const LinkPort = 46580

// ControlFile, in --dir, tells this computer's Rushes where the helper listens and the token it wants.
const ControlFile = "control.json"

// CommandFile, in --dir, is how to run Rushes (a JSON list: the program, then its arguments). Rushes writes it.
const CommandFile = "command.json"

type control struct {
	PID     int    `json:"pid"`
	Port    int    `json:"port"`
	Token   string `json:"token"`
	Version string `json:"version"`
	Name    string `json:"name"`
}

type helper struct {
	srv     *tsnet.Server
	lc      *local.Client
	rushes  []string
	token   string
	dir     string
	mu      sync.Mutex
	fwd     map[string]net.Listener
	ports   []int
	portsAt time.Time
	quit    chan struct{}
}

func main() {
	dir := flag.String("dir", "", "folder for the helper's Tailscale identity and control.json (0700)")
	name := flag.String("name", "", "name to join the account under; must start rushes-")
	rushes := flag.String("rushes", "", `the command that runs Rushes, as a JSON array (default: <dir>/command.json, which Rushes writes)`)
	controlURL := flag.String("control-url", "", "Tailscale control server (tests only)")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}
	if *dir == "" || !strings.HasPrefix(*name, NodePrefix) {
		fmt.Fprintln(os.Stderr, "usage: rushes-link --dir DIR --name rushes-NAME [--rushes '[\"node\",\"cli.js\"]']")
		os.Exit(2)
	}
	var cmd []string
	if *rushes != "" {
		if err := json.Unmarshal([]byte(*rushes), &cmd); err != nil || len(cmd) == 0 {
			log.Fatalf("--rushes must be a JSON array of strings: %v", err)
		}
	}
	if err := os.MkdirAll(*dir, 0o700); err != nil {
		log.Fatal(err)
	}
	unlock, err := lockDir(filepath.Join(*dir, "helper.lock"))
	if err != nil {
		fmt.Println("already running")
		return
	}
	defer unlock()

	h, local, err := start(*dir, *name, *controlURL, cmd)
	if err != nil {
		log.Fatal(err)
	}
	ctl := filepath.Join(*dir, ControlFile)
	if err := writePrivate(ctl, control{PID: os.Getpid(), Port: local.Addr().(*net.TCPAddr).Port, Token: h.token, Version: version, Name: *name}); err != nil {
		log.Fatal(err)
	}
	defer os.Remove(ctl)
	go func() {
		_ = (&http.Server{Handler: http.HandlerFunc(h.serveControl), ReadHeaderTimeout: 10 * time.Second}).Serve(local)
	}()
	log.Printf("rushes-link %s up as %s", version, *name)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	select {
	case <-stop:
	case <-h.quit:
	}
	_ = h.srv.Close()
}

// start joins the account and serves the tailnet side; the caller serves the control side on the listener returned.
func start(dir, name, controlURL string, rushes []string) (*helper, net.Listener, error) {
	h := &helper{rushes: rushes, dir: dir, fwd: map[string]net.Listener{}, token: randomToken(), quit: make(chan struct{})}
	h.srv = &tsnet.Server{Dir: filepath.Join(dir, "tailscale"), Hostname: name, ControlURL: controlURL, Logf: func(string, ...any) {}, UserLogf: log.Printf}
	if err := h.srv.Start(); err != nil {
		return nil, nil, fmt.Errorf("couldn't start Tailscale: %w", err)
	}
	var err error
	if h.lc, err = h.srv.LocalClient(); err != nil {
		return nil, nil, err
	}
	tailnet, err := h.srv.Listen("tcp", fmt.Sprintf(":%d", LinkPort))
	if err != nil {
		return nil, nil, fmt.Errorf("couldn't listen in the account: %w", err)
	}
	go func() {
		_ = (&http.Server{Handler: http.HandlerFunc(h.serveTailnet), ReadHeaderTimeout: 10 * time.Second}).Serve(tailnet)
	}()
	local, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, nil, err
	}
	return h, local, nil
}

func randomToken() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func writePrivate(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": "link", "message": msg})
}

// self is this computer's own user, 0 until it's signed in.
func (h *helper) self(ctx context.Context) (*ipnstate.Status, tailcfg.UserID) {
	st, err := h.lc.Status(ctx)
	if err != nil || st.Self == nil || st.BackendState != "Running" {
		return st, 0
	}
	return st, st.Self.UserID
}

// ---- the tailnet side: the same user's other Rushes computers only ----

func (h *helper) serveTailnet(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	_, me := h.self(ctx)
	who, err := h.lc.WhoIs(ctx, r.RemoteAddr)
	if err != nil {
		who = nil
	}
	if ok, why := allowed(me, who); !ok {
		log.Printf("refused %s: %s", r.RemoteAddr, why)
		// Nothing is shown to the caller: the connection just closes.
		if hj, ok := w.(http.Hijacker); ok {
			if c, _, err := hj.Hijack(); err == nil {
				_ = c.Close()
				return
			}
		}
		w.WriteHeader(http.StatusNotFound)
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/host/desks":
		h.runRushes(w, ctx, "host-desks")
	case r.Method == http.MethodPost && len(parts) == 4 && parts[0] == "host" && parts[1] == "desks" && (parts[3] == "start" || parts[3] == "stop"):
		if !deskID(parts[2]) {
			fail(w, http.StatusBadRequest, "not a desk id")
			return
		}
		h.runRushes(w, ctx, "host-"+parts[3], parts[2])
	case r.Method == http.MethodGet && len(parts) == 2 && parts[0] == "desk":
		h.streamIn(w, r, parts[1])
	default:
		fail(w, http.StatusNotFound, "not here")
	}
}

// runRushes runs `rushes link <what> [id]` and passes its JSON back.
func (h *helper) runRushes(w http.ResponseWriter, ctx context.Context, what string, args ...string) {
	out, err := h.rushesJSON(ctx, what, args...)
	if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	w.Header().Set("content-type", "application/json")
	_, _ = w.Write(out)
}

// command is how to run Rushes: --rushes when given, else <dir>/command.json, read each time, so a Rushes that has
// moved (an npx cache cleared, an upgrade) is found again as soon as any Rushes on this computer rewrites the file.
func (h *helper) command() ([]string, error) {
	if len(h.rushes) > 0 {
		return h.rushes, nil
	}
	b, err := os.ReadFile(filepath.Join(h.dir, CommandFile))
	if err != nil {
		return nil, errors.New("Rushes hasn't said how to run it here yet: open any Rushes desk on this computer")
	}
	var cmd []string
	if err := json.Unmarshal(b, &cmd); err != nil || len(cmd) == 0 {
		return nil, errors.New(CommandFile + " isn't a list of strings")
	}
	return cmd, nil
}

func (h *helper) rushesJSON(ctx context.Context, what string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	rushes, err := h.command()
	if err != nil {
		return nil, err
	}
	argv := append(append(append([]string{}, rushes[1:]...), "link", what), args...)
	cmd := exec.CommandContext(ctx, rushes[0], argv...)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, errors.New(msg)
	}
	if !json.Valid(out) {
		return nil, errors.New("Rushes didn't answer in JSON")
	}
	return out, nil
}

// runningPorts are the ports of the desks running here, asked of Rushes at most every 10 seconds.
func (h *helper) runningPorts(ctx context.Context) []int {
	h.mu.Lock()
	if time.Since(h.portsAt) < 10*time.Second {
		p := h.ports
		h.mu.Unlock()
		return p
	}
	h.mu.Unlock()
	out, err := h.rushesJSON(ctx, "host-desks")
	var list struct {
		Desks []struct {
			Port    *int `json:"port"`
			Running bool `json:"running"`
		} `json:"desks"`
	}
	var ports []int
	if err == nil && json.Unmarshal(out, &list) == nil {
		for _, d := range list.Desks {
			if d.Running && d.Port != nil {
				ports = append(ports, *d.Port)
			}
		}
	}
	h.mu.Lock()
	h.ports, h.portsAt = ports, time.Now()
	h.mu.Unlock()
	return ports
}

// streamIn joins an upgraded connection to a desk running here, on 127.0.0.1, so the desk sees what an SSH tunnel's
// requests look like today and its own Host, Origin and project checks are unchanged. Only a running desk's port.
func (h *helper) streamIn(w http.ResponseWriter, r *http.Request, portText string) {
	port, err := strconv.Atoi(portText)
	if err != nil || !strings.EqualFold(r.Header.Get("Upgrade"), "rushes-desk") {
		fail(w, http.StatusBadRequest, "not a desk stream")
		return
	}
	known := false
	for _, p := range h.runningPorts(r.Context()) {
		known = known || p == port
	}
	if !known {
		fail(w, http.StatusNotFound, "no desk is running on that port here")
		return
	}
	desk, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 5*time.Second)
	if err != nil {
		fail(w, http.StatusBadGateway, "the desk didn't answer")
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		_ = desk.Close()
		fail(w, http.StatusInternalServerError, "can't stream")
		return
	}
	conn, buf, err := hj.Hijack()
	if err != nil {
		_ = desk.Close()
		return
	}
	_, _ = conn.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nUpgrade: rushes-desk\r\nConnection: Upgrade\r\n\r\n"))
	splice(conn, buf.Reader, desk)
}

// splice copies both ways until either side closes. from is read in place of a's own reads (it may hold buffered bytes).
func splice(a net.Conn, from io.Reader, b net.Conn) {
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(b, from); closeWrite(b); done <- struct{}{} }()
	go func() { _, _ = io.Copy(a, b); closeWrite(a); done <- struct{}{} }()
	<-done
	<-done
	_ = a.Close()
	_ = b.Close()
}

func closeWrite(c net.Conn) {
	if cw, ok := c.(interface{ CloseWrite() error }); ok {
		_ = cw.CloseWrite()
	} else {
		_ = c.Close()
	}
}

// ---- the local side: this computer's Rushes, with the token ----

func (h *helper) serveControl(w http.ResponseWriter, r *http.Request) {
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+h.token)) != 1 {
		fail(w, http.StatusUnauthorized, "wrong token")
		return
	}
	ctx := r.Context()
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/status":
		h.status(w, ctx)
	case r.Method == http.MethodGet && r.URL.Path == "/peers":
		h.peers(w, ctx)
	case r.Method == http.MethodGet && len(parts) == 3 && parts[0] == "remote" && parts[2] == "desks":
		h.remote(w, ctx, parts[1], http.MethodGet, "/host/desks")
	case r.Method == http.MethodPost && len(parts) == 5 && parts[0] == "remote" && parts[2] == "desks" && (parts[4] == "start" || parts[4] == "stop"):
		if !deskID(parts[3]) {
			fail(w, http.StatusBadRequest, "not a desk id")
			return
		}
		h.remote(w, ctx, parts[1], http.MethodPost, "/host/desks/"+parts[3]+"/"+parts[4])
	case r.Method == http.MethodPost && r.URL.Path == "/forward":
		h.forward(w, r)
	case r.Method == http.MethodPost && r.URL.Path == "/logout":
		if err := h.lc.Logout(ctx); err != nil {
			fail(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	case r.Method == http.MethodPost && r.URL.Path == "/quit":
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		go func() { time.Sleep(100 * time.Millisecond); close(h.quit) }()
	default:
		fail(w, http.StatusNotFound, "not here")
	}
}

type peerView struct {
	ID       string `json:"id"`
	Host     string `json:"host"`
	DNS      string `json:"dns"`
	OS       string `json:"os"`
	Online   bool   `json:"online"`
	LastSeen string `json:"lastSeen,omitempty"`
}

func (h *helper) status(w http.ResponseWriter, ctx context.Context) {
	st, err := h.lc.StatusWithoutPeers(ctx)
	if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	out := map[string]any{"state": st.BackendState, "authURL": st.AuthURL, "version": version}
	if st.Self != nil && st.BackendState == "Running" {
		self := map[string]any{"host": st.Self.HostName, "dns": strings.TrimSuffix(st.Self.DNSName, "."), "os": st.Self.OS}
		if u, ok := st.User[st.Self.UserID]; ok {
			self["login"] = u.LoginName
			self["user"] = u.DisplayName
		}
		out["self"] = self
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *helper) peers(w http.ResponseWriter, ctx context.Context) {
	st, me := h.self(ctx)
	list := []peerView{}
	if me != 0 {
		for _, p := range st.Peer {
			if !peerListed(me, p) {
				continue
			}
			v := peerView{ID: string(p.ID), Host: p.HostName, DNS: strings.TrimSuffix(p.DNSName, "."), OS: p.OS, Online: p.Online}
			if !p.LastSeen.IsZero() {
				v.LastSeen = p.LastSeen.UTC().Format(time.RFC3339)
			}
			list = append(list, v)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"peers": list})
}

// peerAddr is a listed peer's address on the account, by its stable id.
func (h *helper) peerAddr(ctx context.Context, id string) (string, error) {
	st, me := h.self(ctx)
	if me == 0 {
		return "", errors.New("this computer isn't signed in to Tailscale")
	}
	for _, p := range st.Peer {
		if string(p.ID) == id && peerListed(me, p) && len(p.TailscaleIPs) > 0 {
			return net.JoinHostPort(p.TailscaleIPs[0].String(), strconv.Itoa(LinkPort)), nil
		}
	}
	return "", errors.New("that computer isn't linked")
}

func (h *helper) remote(w http.ResponseWriter, ctx context.Context, peer, method, path string) {
	addr, err := h.peerAddr(ctx, peer)
	if err != nil {
		fail(w, http.StatusNotFound, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, method, "http://"+addr+path, nil)
	res, err := h.srv.HTTPClient().Do(req)
	if err != nil {
		fail(w, http.StatusBadGateway, "that computer didn't answer")
		return
	}
	defer res.Body.Close()
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, io.LimitReader(res.Body, 4<<20))
}

// forward opens (or reuses) a local port that streams into a desk running on another computer.
func (h *helper) forward(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Peer string `json:"peer"`
		Port int    `json:"port"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil || body.Peer == "" || body.Port <= 0 || body.Port > 65535 {
		fail(w, http.StatusBadRequest, "peer and port, please")
		return
	}
	if _, err := h.peerAddr(r.Context(), body.Peer); err != nil {
		fail(w, http.StatusNotFound, err.Error())
		return
	}
	key := body.Peer + ":" + strconv.Itoa(body.Port)
	h.mu.Lock()
	defer h.mu.Unlock()
	if ln, ok := h.fwd[key]; ok {
		writeJSON(w, http.StatusOK, map[string]int{"port": ln.Addr().(*net.TCPAddr).Port})
		return
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	h.fwd[key] = ln
	go h.acceptForward(ln, body.Peer, body.Port, key)
	writeJSON(w, http.StatusOK, map[string]int{"port": ln.Addr().(*net.TCPAddr).Port})
}

func (h *helper) acceptForward(ln net.Listener, peer string, port int, key string) {
	defer func() {
		h.mu.Lock()
		delete(h.fwd, key)
		h.mu.Unlock()
	}()
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			addr, err := h.peerAddr(ctx, peer)
			if err != nil {
				_ = c.Close()
				return
			}
			remote, err := h.srv.Dial(ctx, "tcp", addr)
			if err != nil {
				_ = c.Close()
				return
			}
			_ = remote.SetDeadline(time.Now().Add(15 * time.Second))
			fmt.Fprintf(remote, "GET /desk/%d HTTP/1.1\r\nHost: rushes\r\nConnection: Upgrade\r\nUpgrade: rushes-desk\r\n\r\n", port)
			br := bufio.NewReader(remote)
			res, err := http.ReadResponse(br, nil)
			if err != nil || res.StatusCode != http.StatusSwitchingProtocols {
				_ = remote.Close()
				_ = c.Close()
				return
			}
			_ = remote.SetDeadline(time.Time{})
			splice(c, c, &bufferedConn{Conn: remote, r: br})
		}()
	}
}

// bufferedConn reads through the reader that already holds bytes read past the 101 response.
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (b *bufferedConn) Read(p []byte) (int, error) { return b.r.Read(p) }

func (b *bufferedConn) CloseWrite() error {
	if cw, ok := b.Conn.(interface{ CloseWrite() error }); ok {
		return cw.CloseWrite()
	}
	return b.Conn.Close()
}
