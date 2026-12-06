package main

import (
	"strings"
	"testing"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/views"
)

func whois(user tailcfg.UserID, host string, tags ...string) *apitype.WhoIsResponse {
	n := &tailcfg.Node{User: user, Tags: tags, Hostinfo: (&tailcfg.Hostinfo{Hostname: host}).View()}
	return &apitype.WhoIsResponse{Node: n, UserProfile: &tailcfg.UserProfile{ID: user, LoginName: "someone@example.com"}}
}

func TestAllowed(t *testing.T) {
	const me, other tailcfg.UserID = 7, 8
	cases := []struct {
		name string
		self tailcfg.UserID
		w    *apitype.WhoIsResponse
		ok   bool
	}{
		{"the same user's Rushes computer", me, whois(me, "rushes-macbook"), true},
		{"the same tailnet, another person", me, whois(other, "rushes-macbook"), false},
		{"the same user, not a Rushes computer", me, whois(me, "macbook"), false},
		{"a tagged machine", me, whois(me, "rushes-ci", "tag:ci"), false},
		{"WhoIs failed", me, nil, false},
		{"WhoIs without a profile", me, &apitype.WhoIsResponse{Node: &tailcfg.Node{User: me}}, false},
		{"this computer not signed in", 0, whois(me, "rushes-macbook"), false},
	}
	for _, c := range cases {
		ok, why := allowed(c.self, c.w)
		if ok != c.ok {
			t.Errorf("%s: allowed = %v (%s), want %v", c.name, ok, why, c.ok)
		}
		if !ok && why == "" {
			t.Errorf("%s: refused with no reason for the log", c.name)
		}
	}
}

func TestPeerListed(t *testing.T) {
	const me tailcfg.UserID = 7
	tags := views.SliceOf([]string{"tag:server"})
	if !peerListed(me, &ipnstate.PeerStatus{UserID: me, HostName: "rushes-mini"}) {
		t.Error("the user's own Rushes computer should be listed")
	}
	for name, p := range map[string]*ipnstate.PeerStatus{
		"another user": {UserID: 9, HostName: "rushes-mini"},
		"not Rushes":   {UserID: me, HostName: "mini"},
		"tagged":       {UserID: me, HostName: "rushes-mini", Tags: &tags},
	} {
		if peerListed(me, p) {
			t.Errorf("%s should not be listed", name)
		}
	}
}

func TestDeskID(t *testing.T) {
	for _, ok := range []string{"nyx7ne2n", "abc_12-3"} {
		if !deskID(ok) {
			t.Errorf("%q should be a desk id", ok)
		}
	}
	for _, bad := range []string{"", "--dir", "-x", "a/b", "..", "a b", "a;b", strings.Repeat("a", 65)} {
		if deskID(bad) {
			t.Errorf("%q should not be a desk id", bad)
		}
	}
}
