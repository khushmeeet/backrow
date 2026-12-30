// Backrow is a private room where one group of friends watches Netflix and
// YouTube together and talks while it plays.
package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path"
	"strings"
	"syscall"
	"time"
)

//go:embed web
var webFiles embed.FS

func main() {
	log.SetFlags(0)
	if err := run(); err != nil {
		log.Fatalf("backrow: %v", err)
	}
}

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

func run() error {
	addr := flag.String("addr", env("BACKROW_ADDR", "localhost:8080"), "address to listen on")
	public := flag.String("url", env("BACKROW_URL", "http://localhost:8080"), "the room's public address, as friends open it")
	data := flag.String("data", env("BACKROW_DATA", "backrow.json"), "file that remembers the room")
	flag.Usage = func() {
		fmt.Fprint(os.Stderr, "backrow [flags]                  run the room\nbackrow [flags] extension [dir]  write the browser extensions (default dist)\n\n")
		flag.PrintDefaults()
	}
	flag.Parse()

	room, err := parseRoom(*public)
	if err != nil {
		return err
	}

	switch flag.Arg(0) {
	case "":
	case "extension":
		dir := flag.Arg(1)
		if dir == "" {
			dir = "dist"
		}
		if err := writeExtensions(dir, room); err != nil {
			return err
		}
		log.Printf("Extensions for %s are in %s", room.Host, dir)
		return nil
	default:
		flag.Usage()
		return fmt.Errorf("unknown command %q", flag.Arg(0))
	}

	store, err := OpenStore(*data)
	if err != nil {
		return err
	}
	relay := &Relay{KeyID: os.Getenv("TURN_KEY_ID"), Token: os.Getenv("TURN_KEY_API_TOKEN")}
	hub := NewHub(store, relay.ICE, lookUp)
	hub.Origin = room.Host
	if m := hub.room.media; m != nil && m.Picture == "" {
		hub.lookUp(*m) // it had no answer the last time
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	srv := &http.Server{
		Addr:              *addr,
		Handler:           routes(store.Key(), room, hub),
		ReadHeaderTimeout: 10 * time.Second,
	}
	kept := make(chan struct{})
	go func() { hub.Keep(ctx); close(kept) }()
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()

	log.Printf("Your room: %s://%s/r/%s", room.Scheme, room.Host, store.Key())
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	<-kept
	return nil
}

// parseRoom reads the room's public address and writes it the way browsers do,
// because the extension compares the two.
func parseRoom(s string) (*url.URL, error) {
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, fmt.Errorf("-url %q isn't an address like https://backrow.party", s)
	}
	u.Host = strings.ToLower(u.Host)
	u.Host = strings.TrimSuffix(u.Host, map[string]string{"http": ":80", "https": ":443"}[u.Scheme])
	return u, nil
}

func routes(key string, room *url.URL, hub *Hub) http.Handler {
	mux := http.NewServeMux()

	// The link is the key, so a wrong one looks like any page that isn't there.
	keyed := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if subtle.ConstantTimeCompare([]byte(r.PathValue("key")), []byte(key)) != 1 {
				notFound(w, r)
				return
			}
			h(w, r)
		}
	}
	mux.HandleFunc("GET /r/{key}", keyed(page("room.html", http.StatusOK)))
	mux.HandleFunc("GET /r/{key}/{$}", keyed(page("room.html", http.StatusOK)))
	mux.HandleFunc("GET /r/{key}/ws", keyed(hub.Serve))
	mux.HandleFunc("GET /r/{key}/picture/{id}", keyed(hub.Picture))
	mux.HandleFunc("GET /r/{key}/{file}", keyed(func(w http.ResponseWriter, r *http.Request) {
		browser, ok := strings.CutPrefix(strings.TrimSuffix(r.PathValue("file"), ".zip"), "backrow-")
		files, err := extension(browser, room)
		if !ok || err != nil {
			notFound(w, r)
			return
		}
		z, err := zipFiles(files)
		if err != nil {
			http.Error(w, "Couldn’t build the extension.", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", `attachment; filename="backrow-`+browser+`.zip"`)
		_, _ = w.Write(z)
	}))
	mux.HandleFunc("GET /static/{file}", static)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintln(w, "ok") })
	mux.HandleFunc("GET /{$}", page("home.html", http.StatusOK))
	mux.HandleFunc("/", notFound)

	socket := "ws://" + room.Host
	if room.Scheme == "https" {
		socket = "wss://" + room.Host
	}
	csp := "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self' blob:; " +
		"connect-src 'self' " + socket + "; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("Referrer-Policy", "no-referrer") // the link never travels to another site
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Robots-Tag", "noindex, nofollow")
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
		if room.Scheme == "https" {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		mux.ServeHTTP(w, r)
	})
}

func page(name string, status int) http.HandlerFunc {
	b, err := webFiles.ReadFile("web/" + name)
	if err != nil {
		panic(err)
	}
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		_, _ = w.Write(b)
	}
}

var notFound = page("home.html", http.StatusNotFound)

func static(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	b, err := fs.ReadFile(webFiles, "web/"+name)
	if err != nil || path.Ext(name) == ".html" {
		http.NotFound(w, r)
		return
	}
	tag := fmt.Sprintf(`"%x"`, sha256.Sum256(b))
	w.Header().Set("Content-Type", mime.TypeByExtension(path.Ext(name)))
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", tag)
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	_, _ = w.Write(b)
}
