package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Hub connects people to the Room: it owns the lock, the connections and the
// file. Everyone gets the whole state after every change; it's small, and it
// means nobody can fall out of step by missing a message.
type Hub struct {
	Origin string // the room's public host, when a proxy in front changes ours

	ice   func(context.Context) json.RawMessage
	about func(context.Context, Media) About
	store *Store

	mu    sync.Mutex
	room  *Room
	conns map[*conn]bool
	now   func() time.Time

	patience time.Duration // how long one message may take to go out
}

type conn struct {
	ws     *websocket.Conn
	out    chan []byte
	cancel context.CancelFunc
	member *Member // nil until they come in
}

type inbound struct {
	T        string          `json:"t"`
	Name     string          `json:"name"`
	Token    string          `json:"token"`
	Link     string          `json:"link"`
	Service  string          `json:"service"`
	ID       string          `json:"id"`
	From     string          `json:"from"`
	Title    string          `json:"title"`
	Resolved bool            `json:"resolved"`
	Next     bool            `json:"next"`
	To       string          `json:"to"`
	Data     json.RawMessage `json:"data"`
	At       float64         `json:"at"`
	On       bool            `json:"on"`
	Muted    bool            `json:"muted"`
	Camera   bool            `json:"camera"`
	Block    string          `json:"block"`
	Landed   bool            `json:"landed"`
	Duration float64         `json:"duration"`
	C        float64         `json:"c"`
}

type msg map[string]any

func NewHub(store *Store, ice func(context.Context) json.RawMessage, about func(context.Context, Media) About) *Hub {
	return &Hub{store: store, room: store.Room(), ice: ice, about: about, conns: map[*conn]bool{}, now: time.Now, patience: 10 * time.Second}
}

func (h *Hub) Serve(w http.ResponseWriter, r *http.Request) {
	// Accept refuses other sites' pages: the Origin has to be the room's own.
	var opts websocket.AcceptOptions
	if h.Origin != "" {
		opts.OriginPatterns = []string{h.Origin}
	}
	ws, err := websocket.Accept(w, r, &opts)
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(256 << 10) // call offers with video run to tens of KB

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	c := &conn{ws: ws, out: make(chan []byte, 128), cancel: cancel}

	h.mu.Lock()
	h.conns[c] = true
	h.send(c, h.room.view(h.now()))
	h.mu.Unlock()
	defer h.gone(c)

	go c.write(ctx, h.patience)
	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		var in inbound
		if json.Unmarshal(data, &in) != nil {
			continue
		}
		if in.T == "enter" {
			h.enter(ctx, c, in)
			continue
		}
		h.mu.Lock()
		h.handle(c, in)
		h.mu.Unlock()
	}
}

func (c *conn) write(ctx context.Context, patience time.Duration) {
	defer c.cancel()
	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	// The clock starts when there's something to send, not while it's quiet.
	send := func(f func(context.Context) error) error {
		ctx, done := context.WithTimeout(ctx, patience)
		defer done()
		return f(ctx)
	}
	for {
		var err error
		select {
		case <-ctx.Done():
			return
		case b := <-c.out:
			err = send(func(ctx context.Context) error { return c.ws.Write(ctx, websocket.MessageText, b) })
		case <-ping.C:
			err = send(c.ws.Ping)
		}
		if err != nil {
			return
		}
	}
}

// enter lets someone in, or back into the seat they had.
func (h *Hub) enter(ctx context.Context, c *conn, in inbound) {
	h.mu.Lock()
	if c.member != nil {
		h.mu.Unlock()
		return
	}
	// A seat is only kept for a moment, so it's theirs again before anything slow.
	m := h.room.resume(in.Token, h.now())
	if m != nil {
		for old := range h.conns { // the connection this one replaces
			if old.member == m {
				old.member = nil
				old.cancel()
			}
		}
		c.member = m
		h.changed()
	}
	h.mu.Unlock()

	ice := h.ice(ctx) // may ask the relay's API, so not under the lock

	h.mu.Lock()
	defer h.mu.Unlock()
	if m == nil {
		var err error
		if m, err = h.room.enter(rand.Text()[:10], rand.Text(), in.Name); err != nil {
			code := "name"
			if err == errFull {
				code = "full"
			}
			h.send(c, msg{"t": "error", "code": code})
			return
		}
		c.member = m
	} else if c.member != m {
		return // a newer connection took the seat meanwhile
	}
	h.send(c, msg{"t": "welcome", "you": m.ID, "token": m.token, "ice": ice})
	h.changed()
}

// The rest runs with h.mu held.

func (h *Hub) send(c *conn, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		log.Printf("encoding a message: %v", err)
		return
	}
	select {
	case c.out <- b:
	default:
		c.cancel() // too far behind; they'll reconnect and get a fresh state
	}
}

func (h *Hub) broadcast() {
	v := h.room.view(h.now())
	for c := range h.conns {
		h.send(c, v)
	}
}

// did remembers who did something to the movie, and tells everyone in the room,
// for the line that says "Sam paused it".
func (h *Hub) did(by *Member, what string, at float64) {
	h.room.last = &Act{by.ID, by.Name, what, at}
	for c := range h.conns {
		if c.member != nil {
			h.send(c, msg{"t": "note", "by": by.ID, "name": by.Name, "what": what, "at": at})
		}
	}
}

func (h *Hub) handle(c *conn, in inbound) {
	now := h.now()
	r := h.room

	if in.T == "time" {
		h.send(c, msg{"t": "time", "c": in.C, "s": now.UnixMilli()})
		return
	}
	m := c.member
	if m == nil {
		return
	}

	switch in.T {
	case "leave":
		c.member = nil
		r.leave(m, now)
	case "rename":
		r.rename(in.Name)
	case "put":
		media, ok := parseLink(in.Link)
		if in.Link == "" {
			media, ok = validMedia(in.Service, in.ID)
		}
		if !ok {
			h.send(c, msg{"t": "error", "code": "link"})
			return
		}
		media.Title = cleanTitle(in.Title)
		if r.put(media, now) {
			h.did(m, "put", 0)
			h.lookUp(media)
		} else {
			h.send(c, msg{"t": "error", "code": "already-on"})
		}
	case "moved":
		media, ok := validMedia(in.Service, in.ID)
		if !ok {
			return
		}
		media.Title = cleanTitle(in.Title)
		if r.moved(m, in.From, media, in.Resolved, now) {
			if !in.Resolved {
				h.did(m, map[bool]string{true: "next", false: "pick"}[in.Next], 0)
			}
			h.lookUp(media)
		}
	case "title":
		r.describe(in.ID, About{Title: cleanTitle(in.Title)})
	case "watch":
		r.watch(m, in.On, now)
	case "status":
		r.status(m, in.ID, in.Block, in.Landed, in.Duration, now)
	case "play":
		if r.play(now) {
			h.did(m, "play", 0)
		}
	case "pause":
		if r.pause(now) {
			h.did(m, "pause", 0)
		}
	case "jump":
		if r.jump(in.At, now) {
			h.did(m, "jump", in.At)
		}
	case "ended":
		r.ended(in.ID, now)
	case "keep":
		r.keepPlaying(now)
	case "av":
		m.Muted, m.Camera = in.Muted, in.Camera
	case "signal":
		for to := range h.conns {
			if to.member != nil && to.member.ID == in.To && to != c {
				h.send(to, msg{"t": "signal", "from": m.ID, "data": in.Data})
			}
		}
		return
	default:
		return
	}
	h.changed()
}

func (h *Hub) changed() {
	h.store.Dirty(h.room, h.now())
	h.broadcast()
}

// lookUp fills in what the service says about a title, if it will.
func (h *Hub) lookUp(m Media) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		about := h.about(ctx, m)
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.room.describe(m.ID, about) {
			h.changed()
		}
	}()
}

// Picture sends the artwork of the title that's on. Friends get it from here and
// not from the service, which never learns who's at the door.
func (h *Hub) Picture(w http.ResponseWriter, r *http.Request) {
	from := ""
	h.mu.Lock()
	if m := h.room.media; m != nil && m.ID == r.PathValue("id") {
		from = m.Picture
	}
	h.mu.Unlock()
	b, kind := []byte(nil), ""
	if from != "" {
		b, kind = ask(r.Context(), from)
	}
	if !strings.HasPrefix(kind, "image/") || strings.HasPrefix(kind, "image/svg") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = w.Write(b)
}

func (h *Hub) gone(c *conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.conns, c)
	m := c.member
	if m == nil {
		return
	}
	m.drops++
	drop := m.drops
	h.room.dropped(m, h.now())
	h.changed()
	time.AfterFunc(grace, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if !m.here && m.drops == drop {
			h.room.leave(m, h.now())
			h.changed()
		}
	})
}

// Keep writes the group's place to the file while a movie runs, so a crash
// costs seconds and not the evening.
func (h *Hub) Keep(ctx context.Context) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			h.mu.Lock()
			h.store.Dirty(h.room, h.now())
			h.mu.Unlock()
			if err := h.store.Save(); err != nil {
				log.Printf("saving the room: %v", err)
			}
			return
		case <-t.C:
			h.mu.Lock()
			if h.room.running {
				h.store.Dirty(h.room, h.now())
			}
			h.mu.Unlock()
			if err := h.store.Save(); err != nil {
				log.Printf("saving the room: %v", err)
			}
		}
	}
}
