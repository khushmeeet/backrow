package main

import (
	"context"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Media is a title: a service and its id there. Links are always rebuilt from
// these two, so nobody can send friends to an arbitrary address.
type Media struct {
	Service  string  `json:"service"`
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Named    bool    `json:"named,omitempty"` // the title is what the player itself calls it
	Duration float64 `json:"duration"`
	Picture  string  `json:"picture,omitempty"` // see About
}

func (m Media) key() string       { return m.Service + ":" + m.ID }
func (m Media) same(o Media) bool { return m.key() == o.key() }

var (
	youtubeID = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	netflixID = regexp.MustCompile(`^[0-9]{5,12}$`)
	nfPath    = regexp.MustCompile(`^(?:/[a-z]{2}(?:-[a-z]{2,4})?)?/(?:watch|title)/([0-9]+)`)
	ytPath    = regexp.MustCompile(`^/(?:live|shorts|embed)/([A-Za-z0-9_-]+)`)
)

func validMedia(service, id string) (Media, bool) {
	ok := service == "youtube" && youtubeID.MatchString(id) || service == "netflix" && netflixID.MatchString(id)
	return Media{Service: service, ID: id}, ok
}

// parseLink understands the links people copy out of the address bar or a
// share button.
func parseLink(s string) (Media, bool) {
	s = strings.TrimSpace(s)
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return Media{}, false
	}
	host := strings.ToLower(u.Hostname())
	switch {
	case host == "youtu.be":
		id, _, _ := strings.Cut(strings.TrimPrefix(u.Path, "/"), "/")
		return validMedia("youtube", id)
	case host == "youtube.com" || strings.HasSuffix(host, ".youtube.com"):
		if m := ytPath.FindStringSubmatch(u.Path); m != nil {
			return validMedia("youtube", m[1])
		}
		if u.Path == "/watch" {
			return validMedia("youtube", u.Query().Get("v"))
		}
	case host == "netflix.com" || strings.HasSuffix(host, ".netflix.com"):
		if m := nfPath.FindStringSubmatch(u.Path); m != nil {
			return validMedia("netflix", m[1])
		}
		return validMedia("netflix", u.Query().Get("jbv")) // a title opened over the browse page
	}
	return Media{}, false
}

func cleanTitle(s string) string {
	s = strings.Join(strings.Fields(html.UnescapeString(s)), " ")
	if r := []rune(s); len(r) > 140 {
		s = string(r[:139]) + "…"
	}
	return s
}

// About is what a service says about a title. It's a nicety: either part may be
// empty, and the first person to open the movie can still supply its name.
type About struct {
	Title   string
	Picture string // where the service keeps its artwork
}

var (
	nfTitle       = regexp.MustCompile(`<title[^>]*>([^<]*)`)
	nfPicture     = regexp.MustCompile(`<meta[^>]* property="og:image" content="(https://[a-z0-9.-]+\.nflxso\.net/[^"]+)"`)
	serviceClient = &http.Client{Timeout: 8 * time.Second}
)

func lookUp(ctx context.Context, m Media) About {
	if m.Service == "youtube" {
		return lookUpYouTube(ctx, m.ID)
	}
	page, _ := ask(ctx, "https://www.netflix.com/title/"+m.ID)
	about := About{Title: netflixTitle(string(page))}
	if p := nfPicture.FindSubmatch(page); p != nil && about.Title != "" {
		about.Picture = html.UnescapeString(string(p[1]))
	}
	return about
}

func lookUpYouTube(ctx context.Context, id string) About {
	body, _ := ask(ctx, "https://www.youtube.com/oembed?format=json&url="+
		url.QueryEscape("https://www.youtube.com/watch?v="+id))
	var o struct{ Title string }
	if json.Unmarshal(body, &o) != nil {
		return About{}
	}
	about := About{Title: cleanTitle(o.Title)}
	// The large one is only there for videos uploaded in HD.
	for _, size := range []string{"maxresdefault", "hqdefault"} {
		p := "https://i.ytimg.com/vi/" + id + "/" + size + ".jpg"
		if _, kind := ask(ctx, p); kind != "" {
			about.Picture = p
			break
		}
	}
	return about
}

// ask fetches something from a service. With no good answer, both are empty.
func ask(ctx context.Context, target string) (body []byte, kind string) {
	req, err := http.NewRequestWithContext(ctx, "GET", target, nil)
	if err != nil {
		return nil, ""
	}
	req.Header.Set("Accept-Language", "en")
	// Netflix leaves Go's own name for itself waiting for an answer.
	req.Header.Set("User-Agent", "link-preview/1.0")
	res, err := serviceClient.Do(req)
	if err != nil {
		return nil, ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, ""
	}
	if body, err = io.ReadAll(io.LimitReader(res.Body, 4<<20)); err != nil {
		return nil, ""
	}
	return body, res.Header.Get("Content-Type")
}

func netflixTitle(page string) string {
	m := nfTitle.FindStringSubmatch(page)
	if m == nil {
		return ""
	}
	t, isTitle := strings.CutSuffix(cleanTitle(m[1]), " | Netflix Official Site")
	if !isTitle {
		return ""
	}
	return strings.TrimPrefix(t, "Watch ")
}
