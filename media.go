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
	Duration float64 `json:"duration"`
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

var (
	nfTitle     = regexp.MustCompile(`<title[^>]*>([^<]*)`)
	titleClient = &http.Client{Timeout: 8 * time.Second}
)

// lookUpTitle asks the service what a title is called. It's a nicety: an empty
// answer is fine, and the first person to open the movie can still supply it.
func lookUpTitle(ctx context.Context, m Media) string {
	target := "https://www.netflix.com/title/" + m.ID
	if m.Service == "youtube" {
		target = "https://www.youtube.com/oembed?format=json&url=" +
			url.QueryEscape("https://www.youtube.com/watch?v="+m.ID)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", target, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("Accept-Language", "en")
	res, err := titleClient.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode != http.StatusOK {
		return ""
	}
	if m.Service == "youtube" {
		var o struct{ Title string }
		_ = json.Unmarshal(body, &o)
		return cleanTitle(o.Title)
	}
	return netflixTitle(string(body))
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
