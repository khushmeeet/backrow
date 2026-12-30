package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type server struct {
	t     *testing.T
	http  *httptest.Server
	hub   *Hub
	store *Store
	room  string
}

func newServer(t *testing.T) *server {
	t.Helper()
	store, err := OpenStore(filepath.Join(t.TempDir(), "room.json"))
	if err != nil {
		t.Fatal(err)
	}
	hub := NewHub(store, new(Relay).ICE, func(context.Context, Media) About { return About{"Looked up", "https://i.ytimg.com/a.jpg"} })
	public, _ := url.Parse("https://backrow.party")
	hub.Origin = public.Host
	s := &server{t: t, hub: hub, store: store, http: httptest.NewServer(routes(store.Key(), public, hub))}
	s.room = s.http.URL + "/r/" + store.Key()
	t.Cleanup(s.http.Close)
	return s
}

type client struct {
	*websocket.Conn
	t   *testing.T
	ctx context.Context
}

func (s *server) dial() *client {
	s.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	s.t.Cleanup(cancel)
	ws, _, err := websocket.Dial(ctx, s.room+"/ws", nil)
	if err != nil {
		s.t.Fatal(err)
	}
	s.t.Cleanup(func() { ws.CloseNow() })
	return &client{ws, s.t, ctx}
}

func (c *client) send(m msg) {
	c.t.Helper()
	if err := wsjson.Write(c.ctx, c.Conn, m); err != nil {
		c.t.Fatal(err)
	}
}

// until reads messages until one fits.
func (c *client) until(what string, fits func(map[string]any) bool) map[string]any {
	c.t.Helper()
	for {
		var m map[string]any
		if err := wsjson.Read(c.ctx, c.Conn, &m); err != nil {
			c.t.Fatalf("waiting for %s: %v", what, err)
		}
		if fits(m) {
			return m
		}
	}
}

func (c *client) kind(t string) map[string]any {
	c.t.Helper()
	return c.until(t, func(m map[string]any) bool { return m["t"] == t })
}

func (c *client) enter(name string) map[string]any {
	c.t.Helper()
	c.send(msg{"t": "enter", "name": name})
	return c.kind("welcome")
}

func TestARoomOverTheWire(t *testing.T) {
	s := newServer(t)
	ana, sam := s.dial(), s.dial()

	ana.send(msg{"t": "put", "link": "https://youtu.be/aaaaaaaaaaa"}) // hasn't come in: ignored
	ana.enter("  Ana   B ")
	you := sam.enter("Sam")
	if ice := fmt.Sprint(you["ice"]); !strings.Contains(ice, "stun:") {
		t.Fatalf("told to connect through %s", ice)
	}

	ana.send(msg{"t": "put", "link": "nonsense"})
	if e := ana.kind("error"); e["code"] != "link" {
		t.Fatalf("error = %v", e)
	}
	ana.send(msg{"t": "put", "link": "https://youtu.be/aaaaaaaaaaa"})
	sam.until("the looked-up title", func(m map[string]any) bool {
		media, _ := m["media"].(map[string]any)
		return media != nil && media["title"] == "Looked up"
	})
	ana.send(msg{"t": "put", "link": "https://www.youtube.com/watch?v=aaaaaaaaaaa"})
	if e := ana.kind("error"); e["code"] != "already-on" {
		t.Fatalf("putting on what's already on: %v", e)
	}
	sam.send(msg{"t": "watch", "on": true})
	ana.until("Sam watching", func(m map[string]any) bool {
		members, _ := m["members"].([]any)
		return slices.ContainsFunc(members, func(p any) bool { return p.(map[string]any)["watching"] == true })
	})
	sam.send(msg{"t": "status", "id": "aaaaaaaaaaa", "landed": true, "duration": 600})
	ana.until("Sam ready", func(m map[string]any) bool {
		media, _ := m["media"].(map[string]any)
		return media != nil && media["duration"] == 600.0
	})
	ana.send(msg{"t": "play"}) // Ana isn't watching, but anyone can press play
	sam.until("playing", func(m map[string]any) bool { return m["running"] == true })

	ana.send(msg{"t": "signal", "to": you["you"], "data": msg{"hi": 1}})
	if m := sam.kind("signal"); m["data"].(map[string]any)["hi"] != 1.0 {
		t.Fatalf("signal = %v", m)
	}

	// A dropped connection gets the same seat back, still watching.
	sam.CloseNow()
	back := s.dial()
	back.send(msg{"t": "enter", "name": "Sam", "token": you["token"]})
	if w := back.kind("welcome"); w["you"] != you["you"] {
		t.Fatalf("came back as someone else: %v", w)
	}
	st := back.kind("state")
	if n := len(st["members"].([]any)); n != 2 || st["running"] != true {
		t.Fatalf("after coming back: %v", st)
	}

	ana.send(msg{"t": "rename", "name": "Movie crew"})
	back.until("the room's new name", func(m map[string]any) bool { return m["name"] == "Movie crew" })

	// Closing the last watcher's seat keeps the place, in the file too.
	back.send(msg{"t": "leave"})
	ana.until("paused", func(m map[string]any) bool { return m["t"] == "state" && m["playing"] == false })
	if err := s.store.Save(); err != nil {
		t.Fatal(err)
	}
	again, err := OpenStore(s.store.path)
	if err != nil {
		t.Fatal(err)
	}
	if r := again.Room(); again.Key() != s.store.Key() || r.name != "Movie crew" || r.media.Title != "Looked up" || r.media.Picture == "" {
		t.Fatalf("after a restart: key %q, name %q, media %+v", again.Key(), r.name, r.media)
	}
}

func TestCallNotesReachOnlyWhoTheyAreFor(t *testing.T) {
	s := newServer(t)
	ana, sam, lee := s.dial(), s.dial(), s.dial()
	ana.enter("Ana")
	toSam, toLee := sam.enter("Sam")["you"], lee.enter("Lee")["you"]
	ana.send(msg{"t": "signal", "to": toSam, "data": "for Sam"})
	ana.send(msg{"t": "signal", "to": toLee, "data": "for Lee"})
	if m := sam.kind("signal"); m["data"] != "for Sam" {
		t.Errorf("Sam got the note %v", m["data"])
	}
	if m := lee.kind("signal"); m["data"] != "for Lee" { // the first one to arrive
		t.Errorf("Lee got the note %v", m["data"])
	}
}

func TestEveryoneIsToldWhoDidWhatAndWhoDropped(t *testing.T) {
	s := newServer(t)
	ana, sam := s.dial(), s.dial()
	ana.enter("Ana")
	you := sam.enter("Sam")
	sam.send(msg{"t": "put", "link": "https://youtu.be/aaaaaaaaaaa"})
	if n := ana.kind("note"); n["name"] != "Sam" || n["what"] != "put" {
		t.Fatalf("note = %v", n)
	}
	sam.CloseNow()
	ana.until("Sam away, with the seat kept", func(m map[string]any) bool {
		members, _ := m["members"].([]any)
		return slices.ContainsFunc(members, func(p any) bool {
			who := p.(map[string]any)
			return who["id"] == you["you"] && who["here"] == false
		})
	})
}

func TestAQuietConnectionStaysOpen(t *testing.T) {
	s := newServer(t)
	s.hub.patience = 50 * time.Millisecond
	ana := s.dial()
	ana.enter("Ana")
	time.Sleep(4 * s.hub.patience)
	ana.send(msg{"t": "put", "link": "nonsense"})
	if e := ana.kind("error"); e["code"] != "link" {
		t.Fatalf("error = %v", e)
	}
}

// Someone back in time keeps their seat, however slow the relay is.
func TestASlowRelayDoesNotCostTheSeat(t *testing.T) {
	s := newServer(t)
	sam := s.dial()
	you := sam.enter("Sam")
	sam.CloseNow()

	slow := make(chan struct{})
	s.hub.mu.Lock()
	s.hub.ice = func(context.Context) json.RawMessage { <-slow; return directOnly }
	s.hub.mu.Unlock()
	back := s.dial()
	back.send(msg{"t": "enter", "name": "Sam", "token": you["token"]})
	back.until("the seat", func(m map[string]any) bool {
		members, _ := m["members"].([]any)
		return len(members) == 1 && members[0].(map[string]any)["here"] == true
	})
	close(slow)
	if w := back.kind("welcome"); w["you"] != you["you"] {
		t.Fatalf("came back as someone else: %v", w)
	}
}

// A connection can die without either end hearing of it, so the seat may still
// look taken when its owner comes back.
func TestComingBackBeforeTheOldConnectionIsGone(t *testing.T) {
	s := newServer(t)
	old := s.dial()
	you := old.enter("Sam")
	back := s.dial()
	back.send(msg{"t": "enter", "name": "Sam", "token": you["token"]})
	if w := back.kind("welcome"); w["you"] != you["you"] {
		t.Fatalf("came back as someone else: %v", w)
	}
	for {
		if _, _, err := old.Read(old.ctx); err != nil {
			break
		}
	}
	if old.ctx.Err() != nil {
		t.Fatal("the old connection was left open")
	}
	// Losing the old one mustn't look like Sam dropping again.
	for range 100 {
		s.hub.mu.Lock()
		conns := len(s.hub.conns)
		s.hub.mu.Unlock()
		if conns == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	s.hub.mu.Lock()
	defer s.hub.mu.Unlock()
	if v := s.hub.room.view(time.Now()); len(s.hub.conns) != 1 || len(v.Members) != 1 || !v.Members[0].Here {
		t.Fatalf("%d connections, members %+v", len(s.hub.conns), v.Members)
	}
}

func TestWhoIsTurnedAwayAtTheDoor(t *testing.T) {
	s := newServer(t)
	var last *client
	for i := range maxPeople {
		last = s.dial()
		last.enter(fmt.Sprint("p", i))
	}
	late := s.dial()
	late.send(msg{"t": "enter", "name": "Late"})
	if e := late.kind("error"); e["code"] != "full" {
		t.Fatalf("a seventh person got %v", e)
	}
	last.send(msg{"t": "leave"})
	late.until("room for one more", func(m map[string]any) bool { return m["t"] == "state" && m["space"] == 1.0 })
	late.send(msg{"t": "enter", "name": "  "})
	if e := late.kind("error"); e["code"] != "name" {
		t.Fatalf("someone with no name got %v", e)
	}
	late.enter("Late") // the same connection can try again
}

func TestSomeoneTooFarBehindIsCutOff(t *testing.T) {
	cut := false
	c := &conn{out: make(chan []byte, 2), cancel: func() { cut = true }}
	h := new(Hub)
	h.send(c, 1)
	h.send(c, 2)
	if cut {
		t.Fatal("cut off while there was still room")
	}
	h.send(c, 3) // it mustn't wait: the whole room is behind this
	if !cut {
		t.Fatal("still connected, and missing a message")
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// services stands in for YouTube and Netflix: what's at each address. Anything
// else isn't there.
func services(t *testing.T, at map[string]string) {
	was := serviceClient.Transport
	t.Cleanup(func() { serviceClient.Transport = was })
	serviceClient.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		if name := r.Header.Get("User-Agent"); name == "" || strings.HasPrefix(name, "Go-") {
			t.Errorf("asked %s as %q, which Netflix doesn't answer", r.URL.Host, name)
		}
		body, ok := at[r.URL.String()]
		res := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}
		if !ok {
			res.StatusCode = 404
		}
		if strings.HasSuffix(r.URL.Path, ".jpg") {
			res.Header.Set("Content-Type", "image/jpeg")
		}
		return res, nil
	})
}

func TestLookingUpATitle(t *testing.T) {
	const (
		clipAt  = "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Daaaaaaaaaaa"
		filmAt  = "https://www.netflix.com/title/80000001"
		large   = "https://i.ytimg.com/vi/aaaaaaaaaaa/maxresdefault.jpg"
		small   = "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg"
		artwork = "https://occ-0-1.1.nflxso.net/art.jpg?r=1&amp;s=2"
	)
	filmPage := func(picture string) string {
		return `<title>Watch A Film | Netflix Official Site</title><meta data-rh="true" property="og:image" content="` + picture + `"/>`
	}
	for _, c := range []struct {
		media Media
		at    map[string]string
		want  About
	}{
		{clip, map[string]string{clipAt: `{"title":"Tom &amp; Jerry"}`, large: "x", small: "x"}, About{"Tom & Jerry", large}},
		{clip, map[string]string{clipAt: `{"title":"Old"}`, small: "x"}, About{"Old", small}},
		{clip, map[string]string{clipAt: `{"title":"` + strings.Repeat("é", 200) + `"}`}, About{Title: strings.Repeat("é", 139) + "…"}},
		{clip, map[string]string{clipAt: `not JSON`, large: "x"}, About{}},
		{clip, nil, About{}},
		{film, map[string]string{filmAt: filmPage(artwork)}, About{"A Film", "https://occ-0-1.1.nflxso.net/art.jpg?r=1&s=2"}},
		{film, map[string]string{filmAt: filmPage("https://evil.example/.nflxso.net/art.jpg")}, About{Title: "A Film"}},
		{film, map[string]string{filmAt: `<title>Netflix</title>`}, About{}},
		{film, nil, About{}},
	} {
		services(t, c.at)
		if got := lookUp(t.Context(), c.media); got != c.want {
			t.Errorf("%s with %v: %+v, want %+v", c.media.Service, c.at, got, c.want)
		}
	}
	serviceClient.Transport = roundTrip(func(*http.Request) (*http.Response, error) { return nil, io.ErrUnexpectedEOF })
	if got := lookUp(t.Context(), clip); got != (About{}) {
		t.Errorf("with no answer: %+v", got)
	}
}

func TestOnlyThePictureOfWhatsOnIsSent(t *testing.T) {
	const at = "https://i.ytimg.com/a.jpg"
	s := newServer(t)
	get := func(id string) (int, string) {
		t.Helper()
		res, err := http.Get(s.room + "/picture/" + id)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, res.Header.Get("Content-Type") + " " + string(b)
	}
	services(t, map[string]string{at: "a picture", "https://www.netflix.com/": "a page"})
	if code, _ := get(clip.ID); code != 404 {
		t.Errorf("with nothing on: %d", code)
	}
	on := clip
	on.Picture = at
	s.hub.room.put(on, time.Now())
	if code, got := get(clip.ID); code != 200 || got != "image/jpeg a picture" {
		t.Errorf("what's on: %d %q", code, got)
	}
	if code, _ := get(film.ID); code != 404 {
		t.Errorf("another title: %d", code)
	}
	s.hub.room.media.Picture = "https://www.netflix.com/"
	if code, _ := get(clip.ID); code != 404 {
		t.Errorf("something that isn't a picture: %d", code)
	}
}

func TestRoomAddressIsWrittenAsBrowsersDo(t *testing.T) {
	for in, want := range map[string]string{
		"https://Backrow.Party":      "https://backrow.party",
		"https://backrow.party:443":  "https://backrow.party",
		"http://localhost:80":        "http://localhost",
		"http://localhost:8080":      "http://localhost:8080",
		"https://backrow.party:8443": "https://backrow.party:8443",
	} {
		u, err := parseRoom(in)
		if err != nil {
			t.Fatal(err)
		}
		if got := u.Scheme + "://" + u.Host; got != want {
			t.Errorf("%s = %s, want %s", in, got, want)
		}
	}
	if _, err := parseRoom("backrow.party"); err == nil {
		t.Error("took an address with no https")
	}
}

func TestTheLinkIsTheKey(t *testing.T) {
	s := newServer(t)
	get := func(u string) *http.Response {
		res, err := http.Get(u)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res
	}
	if r := get(s.room); r.StatusCode != 200 || r.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("room: %s %v", r.Status, r.Header)
	}
	// The room is on https, so its page has to stay there, its socket too.
	if h := get(s.room).Header; h.Get("Strict-Transport-Security") == "" || !strings.Contains(h.Get("Content-Security-Policy"), " wss://backrow.party;") {
		t.Errorf("an https room sends %v", h)
	}
	if r := get(s.room + "/"); r.StatusCode != 200 {
		t.Errorf("the link with a slash after it: %s", r.Status)
	}
	for _, p := range []string{"/r/wrong", "/r/wrong/", "/r/wrong/ws", "/r/wrong/backrow-chrome.zip", "/r/", "/r/" + s.store.Key() + "/backrow-opera.zip", "/static/room.html"} {
		if r := get(s.http.URL + p); r.StatusCode != 404 {
			t.Errorf("%s: %s, want 404", p, r.Status)
		}
	}
	// Another site's page can't use a link it has somehow learned.
	_, _, err := websocket.Dial(t.Context(), s.room+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://evil.example"}}})
	if err == nil {
		t.Error("another site's page got a connection")
	}
	ws, _, err := websocket.Dial(t.Context(), s.room+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://backrow.party"}}})
	if err != nil {
		t.Fatalf("the room's own page, through a proxy: %v", err)
	}
	ws.CloseNow()
}

func TestExtensionPackages(t *testing.T) {
	s := newServer(t)
	for _, browser := range []string{"chrome", "safari"} {
		res, err := http.Get(s.room + "/backrow-" + browser + ".zip")
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
		if err != nil {
			t.Fatal(err)
		}
		read := func(name string) string {
			f, err := z.Open(name)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			b, _ := io.ReadAll(f)
			return string(b)
		}
		var m struct {
			Hosts      []string       `json:"host_permissions"`
			Background map[string]any `json:"background"`
			Icons      map[string]string
		}
		if err := json.Unmarshal([]byte(read("manifest.json")), &m); err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(m.Hosts, " "); got != "https://*.netflix.com/* https://*.youtube.com/* https://backrow.party/*" {
			t.Errorf("%s can reach %s", browser, got)
		}
		if _, worker := m.Background["service_worker"]; worker != (browser == "chrome") {
			t.Errorf("%s background = %v", browser, m.Background)
		}
		// Safari lists what Chrome's worker imports for itself.
		if browser == "safari" {
			imports := regexp.MustCompile(`importScripts\(([^)]*)\)`).FindStringSubmatch(read("background.js"))[1]
			want := strings.ReplaceAll(imports, "'", "") + ", background.js"
			got := strings.Trim(strings.ReplaceAll(fmt.Sprint(m.Background["scripts"]), " ", ", "), "[]")
			if got != want {
				t.Errorf("Safari loads %q in the background, Chrome %q", got, want)
			}
		}
		for _, f := range m.Icons {
			read(f)
		}
		if !strings.Contains(read("config.js"), `"https://backrow.party"`) {
			t.Errorf("%s config.js = %s", browser, read("config.js"))
		}
	}
}

func TestWhatBrowsersMayDoWithAPage(t *testing.T) {
	s := newServer(t)
	get := func(u, tag string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest("GET", u, nil)
		req.Header.Set("If-None-Match", tag)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res
	}
	h := get(s.room, "").Header
	if !strings.Contains(h.Get("Content-Security-Policy"), "frame-ancestors 'none'") {
		t.Error("another site may put the room inside its own page")
	}
	if h.Get("X-Content-Type-Options") != "nosniff" {
		t.Error("browsers may guess what a file is")
	}
	// Browsers ask each time, and are only sent what changed.
	first := get(s.http.URL+"/static/app.js", "")
	if first.StatusCode != 200 || first.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("app.js: %s %v", first.Status, first.Header)
	}
	if r := get(s.http.URL+"/static/app.js", first.Header.Get("ETag")); r.StatusCode != 304 {
		t.Errorf("app.js when it hasn't changed: %s, want 304", r.Status)
	}
	if r := get(s.http.URL+"/static/app.js", `"an old one"`); r.StatusCode != 200 {
		t.Errorf("app.js when it has changed: %s, want 200", r.Status)
	}
}

func TestThePlaceIsWrittenDownAsTheMovieRuns(t *testing.T) {
	p := filepath.Join(t.TempDir(), "room.json")
	synctest.Test(t, func(t *testing.T) {
		saved := func() float64 {
			t.Helper()
			s, err := OpenStore(p)
			if err != nil {
				t.Fatal(err)
			}
			return s.Room().pos
		}
		store, err := OpenStore(p)
		if err != nil {
			t.Fatal(err)
		}
		hub := NewHub(store, new(Relay).ICE, nil)
		ctx, stop := context.WithCancel(t.Context())
		go hub.Keep(ctx)

		hub.mu.Lock()
		ana, err := hub.room.enter("ana", "token", "Ana")
		if err != nil {
			t.Fatal(err)
		}
		hub.room.put(film, time.Now())
		hub.room.watch(ana, true, time.Now())
		hub.room.status(ana, film.ID, blockNone, true, 0, time.Now())
		hub.room.play(time.Now())
		hub.mu.Unlock()

		time.Sleep(61 * time.Second) // a crash now loses two seconds at most
		synctest.Wait()
		if got := saved(); got < 58 || got > 61 {
			t.Errorf("61 s in, the file says %.1f", got)
		}
		time.Sleep(900 * time.Millisecond) // between two looks
		stop()
		synctest.Wait()
		if got := saved(); got < 61 {
			t.Errorf("stopped at 61.9 s, and the file says %.1f", got)
		}
	})
}

func TestDamagedFileIsNotReplaced(t *testing.T) {
	p := filepath.Join(t.TempDir(), "room.json")
	if err := os.WriteFile(p, []byte(`{"key":"abc`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenStore(p); err == nil {
		t.Fatal("opened a damaged file, which would change the room's link")
	}
}

func TestRelay(t *testing.T) {
	calls := 0
	fail := false
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if fail {
			w.WriteHeader(500)
			return
		}
		if r.URL.Path != "/v1/turn/keys/id/credentials/generate-ice-servers" || r.Header.Get("Authorization") != "Bearer secret" {
			t.Errorf("asked %s with %q", r.URL.Path, r.Header.Get("Authorization"))
		}
		w.WriteHeader(201)
		io.WriteString(w, `{"iceServers":[{"urls":["turn:x"],"username":"u","credential":"c"}]}`)
	}))
	defer api.Close()

	r := &Relay{KeyID: "id", Token: "secret", base: api.URL}
	for range 2 {
		if got := string(r.ICE(t.Context())); !strings.Contains(got, "turn:x") {
			t.Fatalf("ICE = %s", got)
		}
	}
	if calls != 1 {
		t.Fatalf("asked %d times, want 1", calls)
	}
	fail = true
	r.from = time.Now().Add(-relayReuse - time.Hour)
	for range 2 { // it can't be renewed, but it still works
		if got := string(r.ICE(t.Context())); !strings.Contains(got, "turn:x") {
			t.Fatalf("with a login still good: %s", got)
		}
	}
	if calls != 2 {
		t.Fatalf("asked %d times, want 2: a failure is remembered for a moment", calls)
	}
	if got := (&Relay{KeyID: "id", Token: "secret", base: api.URL}).ICE(t.Context()); string(got) != string(directOnly) {
		t.Fatalf("with the relay down: %s", got)
	}
}
