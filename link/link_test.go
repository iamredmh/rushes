package main

// §45.6 integration: two helpers on Tailscale's test control server. Under one user, A lists B, reads B's desks, starts
// one, and a request through A's forward reaches the desk running on B. Under two users, A lists nothing and B drops
// A's connection before Rushes is asked anything.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tailscale.com/net/netns"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

func startTestControl(t *testing.T, sameUser bool) string {
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	derp := integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1")
	c := &testcontrol.Server{DERPMap: derp, DNSConfig: &tailcfg.DNSConfig{Proxied: true}, MagicDNSDomain: "tail-scale.ts.net", AllNodesSameUser: sameUser, Logf: logger.Discard}
	c.HTTPTestServer = httptest.NewUnstartedServer(c)
	c.HTTPTestServer.Start()
	t.Cleanup(c.HTTPTestServer.Close)
	return c.HTTPTestServer.URL
}

// fakeRushes writes a script that answers `link host-desks|host-start|host-stop` with one desk on deskPort. Each run adds
// a line to the file *calls names, when given.
func fakeRushes(t *testing.T, deskPort int, calls *string) []string {
	dir := t.TempDir()
	count := filepath.Join(dir, "calls")
	script := filepath.Join(dir, "rushes.sh")
	body := fmt.Sprintf(`#!/bin/sh
echo x >> %q
case "$2" in
  host-desks) echo '{"computer":{"name":"Mac mini","kind":"desktop"},"desks":[{"id":"d1","name":"Launch","port":%d,"running":true}]}' ;;
  host-start) echo '{"id":"'"$3"'","port":%d}' ;;
  host-stop) echo '{"id":"'"$3"'","stopped":true}' ;;
  *) echo "unknown $2" >&2; exit 1 ;;
esac
`, count, deskPort, deskPort)
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	if calls != nil {
		*calls = count
	}
	return []string{"/bin/sh", script}
}

type running struct {
	h    *helper
	base string
}

func startHelper(t *testing.T, controlURL, name string, rushes []string) running {
	h, local, err := start(filepath.Join(t.TempDir(), name), name, controlURL, rushes)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = h.srv.Close() })
	srv := &http.Server{Handler: http.HandlerFunc(h.serveControl)}
	go func() { _ = srv.Serve(local) }()
	t.Cleanup(func() { _ = srv.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := h.srv.Up(ctx); err != nil {
		t.Fatal(err)
	}
	return running{h: h, base: "http://" + local.Addr().String()}
}

func (r running) call(t *testing.T, method, path, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, r.base+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+r.h.token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

// waitPeers polls A's /peers until it lists n computers (peers take a moment to appear).
func waitPeers(t *testing.T, a running, n int) []any {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		_, out := a.call(t, "GET", "/peers", "")
		peers, _ := out["peers"].([]any)
		if len(peers) == n || time.Now().After(deadline) {
			return peers
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func TestTwoComputersOneUser(t *testing.T) {
	if testing.Short() {
		t.Skip("starts Tailscale nodes")
	}
	desk := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "desk on B, host %s", r.Host)
	}))
	defer desk.Close()
	deskPort := desk.Listener.Addr().(*net.TCPAddr).Port

	control := startTestControl(t, true)
	a := startHelper(t, control, "rushes-a", fakeRushes(t, 1, nil))
	b := startHelper(t, control, "rushes-b", fakeRushes(t, deskPort, nil))

	if code, _ := a.call(t, "GET", "/peers", ""); code != 200 {
		t.Fatalf("peers: %d", code)
	}
	if req, _ := http.NewRequest("GET", a.base+"/peers", nil); true {
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != http.StatusUnauthorized {
			t.Fatalf("control without the token should be refused, got %v %v", res, err)
		}
	}
	_, st := a.call(t, "GET", "/status", "")
	if st["state"] != "Running" {
		t.Fatalf("status: %v", st)
	}

	peers := waitPeers(t, a, 1)
	if len(peers) != 1 {
		t.Fatalf("A should list B, got %v", peers)
	}
	bID := peers[0].(map[string]any)["id"].(string)
	if host := peers[0].(map[string]any)["host"]; host != "rushes-b" {
		t.Fatalf("peer host %v", host)
	}

	code, desks := a.call(t, "GET", "/remote/"+bID+"/desks", "")
	if code != 200 || desks["computer"].(map[string]any)["name"] != "Mac mini" {
		t.Fatalf("B's desks: %d %v", code, desks)
	}
	code, started := a.call(t, "POST", "/remote/"+bID+"/desks/d1/start", "{}")
	if code != 200 || started["id"] != "d1" {
		t.Fatalf("start on B: %d %v", code, started)
	}

	code, fwd := a.call(t, "POST", "/forward", fmt.Sprintf(`{"peer":%q,"port":%d}`, bID, deskPort))
	if code != 200 {
		t.Fatalf("forward: %d %v", code, fwd)
	}
	local := int(fwd["port"].(float64))
	res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/", local))
	if err != nil {
		t.Fatal(err)
	}
	text, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if want := fmt.Sprintf("desk on B, host 127.0.0.1:%d", local); string(text) != want {
		t.Fatalf("through the forward: %q, want %q", text, want)
	}
	// The same forward again is the same port.
	if _, again := a.call(t, "POST", "/forward", fmt.Sprintf(`{"peer":%q,"port":%d}`, bID, deskPort)); int(again["port"].(float64)) != local {
		t.Fatalf("forward reused: %v", again)
	}

	// A port with no desk running on B is refused there.
	_, other := a.call(t, "POST", "/forward", fmt.Sprintf(`{"peer":%q,"port":%d}`, bID, deskPort+1))
	if res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/", int(other["port"].(float64)))); err == nil {
		res.Body.Close()
		t.Fatal("a port with no desk on B should not answer")
	}
	_ = b
}

func TestTwoUsersAreNotLinked(t *testing.T) {
	if testing.Short() {
		t.Skip("starts Tailscale nodes")
	}
	control := startTestControl(t, false)
	var bCalls string
	a := startHelper(t, control, "rushes-a", fakeRushes(t, 1, nil))
	b := startHelper(t, control, "rushes-b", fakeRushes(t, 1, &bCalls))

	time.Sleep(2 * time.Second)
	if peers := waitPeers(t, a, 0); len(peers) != 0 {
		t.Fatalf("another user's computer should not be listed: %v", peers)
	}
	// Dialled directly, B drops the connection without asking Rushes anything.
	st, err := b.h.lc.Status(context.Background())
	if err != nil || len(st.Self.TailscaleIPs) == 0 {
		t.Fatalf("B's address: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("http://%s/host/desks", net.JoinHostPort(st.Self.TailscaleIPs[0].String(), fmt.Sprint(LinkPort))), nil)
	if res, err := a.h.srv.HTTPClient().Do(req); err == nil {
		res.Body.Close()
		t.Fatalf("B answered another user: %d", res.StatusCode)
	}
	if _, err := os.Stat(bCalls); err == nil {
		t.Fatal("B asked Rushes about a refused caller")
	}
}
