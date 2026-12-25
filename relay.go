package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Without a relay, browsers only need to learn their own public address.
var directOnly = json.RawMessage(`[{"urls":["stun:stun.cloudflare.com:3478"]}]`)

const (
	relayTTL   = 24 * time.Hour
	relayReuse = 6 * time.Hour // leaves 18 hours on any login we hand out
)

// Relay gets short-lived logins for Cloudflare's TURN service, which carries
// the encrypted call for people whose network blocks direct ones. It's
// optional: with no key, or if Cloudflare doesn't answer, calls stay direct.
type Relay struct {
	KeyID, Token string
	base         string // for tests

	mu   sync.Mutex
	ice  json.RawMessage
	from time.Time
}

func (t *Relay) ICE(ctx context.Context) json.RawMessage {
	if t.KeyID == "" || t.Token == "" {
		return directOnly
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ice != nil && time.Since(t.from) < relayReuse {
		return t.ice
	}
	ice, err := t.fetch(ctx)
	if err != nil {
		log.Printf("no relay, calls will be direct only: %v", err)
		return directOnly
	}
	t.ice, t.from = ice, time.Now()
	return ice
}

func (t *Relay) fetch(ctx context.Context) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	base := t.base
	if base == "" {
		base = "https://rtc.live.cloudflare.com"
	}
	body := fmt.Sprintf(`{"ttl":%d}`, int(relayTTL.Seconds()))
	req, err := http.NewRequestWithContext(ctx, "POST",
		base+"/v1/turn/keys/"+t.KeyID+"/credentials/generate-ice-servers", strings.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+t.Token)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("the relay answered %s", res.Status)
	}
	var out struct {
		ICEServers json.RawMessage `json:"iceServers"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&out); err != nil {
		return nil, err
	}
	if len(out.ICEServers) == 0 || out.ICEServers[0] != '[' {
		return nil, fmt.Errorf("the relay's answer has no servers in it")
	}
	return out.ICEServers, nil
}
