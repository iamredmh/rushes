package main

// §45.2 "Who can reach it": the only callers let through are the same Tailscale user's own Rushes computers. Not the
// same tailnet: a shared or work tailnet's other people are refused, and so are tagged machines (they belong to no
// person) and any machine whose name doesn't start "rushes-".

import (
	"strings"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

// NodePrefix starts the name every Rushes computer joins the account under.
const NodePrefix = "rushes-"

// allowed says whether a caller may reach this computer, and why not when it may not (for this computer's own log;
// the caller is told nothing).
func allowed(self tailcfg.UserID, w *apitype.WhoIsResponse) (bool, string) {
	if self == 0 {
		return false, "this computer isn't signed in yet"
	}
	if w == nil || w.Node == nil || w.UserProfile == nil {
		return false, "Tailscale couldn't say who it is"
	}
	name := w.Node.Hostinfo.Hostname()
	if w.Node.IsTagged() {
		return false, "a tagged machine (" + name + "), not a person's"
	}
	if w.Node.User != self || w.UserProfile.ID != self {
		return false, "signed in as someone else (" + w.UserProfile.LoginName + ")"
	}
	if !strings.HasPrefix(name, NodePrefix) {
		return false, "not a Rushes computer (" + name + ")"
	}
	return true, ""
}

// deskID says whether s can be a desk's id: what Rushes makes (letters, digits, _ and -), never something the Rushes
// command line would read as an option.
func deskID(s string) bool {
	if s == "" || len(s) > 64 || s[0] == '-' {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

// peerListed says whether a peer shows under Your other computers: the same rule, read from status instead of WhoIs.
func peerListed(self tailcfg.UserID, p *ipnstate.PeerStatus) bool {
	if self == 0 || p == nil || p.UserID != self || !strings.HasPrefix(p.HostName, NodePrefix) {
		return false
	}
	return p.Tags == nil || p.Tags.Len() == 0
}
