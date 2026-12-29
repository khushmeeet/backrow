package main

import (
	"errors"
	"slices"
	"strings"
	"time"
)

const (
	maxPeople = 6
	// startLead gives a "play" time to reach everyone before the first frame.
	startLead = 250 * time.Millisecond
	// grace is how long someone whose connection dropped keeps their seat.
	grace = 5 * time.Second
	// atEnd is how close to the end of a title counts as having finished it.
	atEnd     = 5.0
	maxPlaces = 500

	longestName     = 24 // a person's
	longestRoomName = 40
)

var (
	errFull    = errors.New("full")
	errNotHere = errors.New("not in the room")
)

// Why a watcher is holding the movie.
const (
	blockNone      = ""
	blockBuffering = "buffering"
	blockAd        = "ad"
	blockLoading   = "loading"
)

type Member struct {
	ID       string
	Name     string
	Watching bool
	Muted    bool
	Camera   bool

	token   string
	drops   int
	here    bool // false while their connection is down, for up to grace
	block   string
	ignored bool // someone pressed Keep playing; stays until they catch up
	late    bool // joined a movie already on its way and hasn't landed yet
}

func (m *Member) holds() bool {
	return m.here && m.Watching && m.block != blockNone && !m.ignored && !m.late
}

// Room holds the rules of the room. It does no I/O and no locking: Hub calls
// it with its mutex held and passes in the time.
type Room struct {
	name    string // empty until someone gives it one
	members []*Member
	media   *Media
	places  map[string]Place

	playing bool    // what the group asked for
	running bool    // playing, and nobody is holding it
	pos     float64 // seconds into the title at the moment `at`
	at      time.Time
	over    bool  // the title ran out here, so Play starts it again
	putAt   int64 // server clock, ms: when someone last put a title on; 0 until then
	last    *Act  // why the movie is as it is; nil if that was nobody's doing
}

// Act is something a person did to the movie.
type Act struct {
	By   string  `json:"by"`
	Name string  `json:"name"`
	What string  `json:"what"`
	At   float64 `json:"at"`
}

// Place is where the group stopped in a title.
type Place struct {
	Position float64   `json:"position"`
	Title    string    `json:"title,omitempty"`
	Named    bool      `json:"named,omitempty"` // as in Media
	Duration float64   `json:"duration,omitempty"`
	Seen     time.Time `json:"seen"`
}

func NewRoom() *Room { return &Room{places: map[string]Place{}} }

func (r *Room) member(id string) *Member {
	for _, m := range r.members {
		if m.ID == id {
			return m
		}
	}
	return nil
}

func (r *Room) position(now time.Time) float64 {
	p := r.pos
	if r.running && now.After(r.at) {
		p += now.Sub(r.at).Seconds()
	}
	if r.media != nil && r.media.Duration > 0 {
		p = min(p, r.media.Duration)
	}
	return p
}

func (r *Room) setPosition(p float64, now time.Time) {
	p = max(p, 0)
	if r.media != nil && r.media.Duration > 0 {
		p = min(p, r.media.Duration)
	}
	r.pos, r.at, r.over = p, now, false
	if r.running {
		r.at = now.Add(startLead)
	}
}

// update starts or stops the movie after anything that could change whether
// it should be running.
func (r *Room) update(now time.Time) {
	running := r.playing && !slices.ContainsFunc(r.members, (*Member).holds)
	if running == r.running {
		return
	}
	p := r.position(now)
	r.running = running
	r.setPosition(p, now)
	r.keepPlace(now)
}

func (r *Room) watchers() int {
	n := 0
	for _, m := range r.members {
		if m.Watching {
			n++
		}
	}
	return n
}

func (r *Room) keepPlace(now time.Time) {
	if r.media == nil {
		return
	}
	p := r.position(now)
	if d := r.media.Duration; d > 0 && p > d-atEnd {
		p = 0 // finished: next time starts from the beginning
	}
	r.places[r.media.key()] = Place{p, r.media.Title, r.media.Named, r.media.Duration, now}
	for len(r.places) > maxPlaces {
		oldest := ""
		for k, v := range r.places {
			if oldest == "" || v.Seen.Before(r.places[oldest].Seen) {
				oldest = k
			}
		}
		delete(r.places, oldest)
	}
}

func cleanName(s string, longest int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > longest {
		s = strings.TrimSpace(string(r[:longest]))
	}
	return s
}

// rename gives the room a name, or takes it away.
func (r *Room) rename(name string) { r.name = cleanName(name, longestRoomName) }

func (r *Room) enter(id, token, name string) (*Member, error) {
	if name = cleanName(name, longestName); name == "" {
		return nil, errors.New("a name is needed")
	}
	if len(r.members) >= maxPeople {
		return nil, errFull
	}
	m := &Member{ID: id, token: token, Name: name, here: true}
	r.members = append(r.members, m)
	return m, nil
}

// resume gives someone their seat back after a dropped connection.
func (r *Room) resume(token string, now time.Time) *Member {
	for _, m := range r.members {
		if token != "" && m.token == token {
			m.here = true
			r.update(now)
			return m
		}
	}
	return nil
}

func (r *Room) dropped(m *Member, now time.Time) {
	m.here = false
	r.update(now)
}

func (r *Room) leave(m *Member, now time.Time) {
	i := slices.Index(r.members, m)
	if i < 0 {
		return
	}
	r.watch(m, false, now)
	r.members = slices.Delete(r.members, i, i+1)
	r.update(now)
}

func (r *Room) watch(m *Member, on bool, now time.Time) {
	if m.Watching == on || (on && r.media == nil) {
		return
	}
	m.block, m.ignored = blockNone, false
	m.late = on && r.playing
	if on && !r.playing {
		m.block = blockLoading // until their player says otherwise
	}
	m.Watching = on
	if !on && r.watchers() == 0 && r.playing {
		r.playing, r.last = false, nil
	}
	r.update(now)
}

// status is what a watcher's own player reports about the title it's on.
func (r *Room) status(m *Member, id, block string, landed bool, duration float64, now time.Time) {
	if r.media == nil || r.media.ID != id || !m.Watching {
		return
	}
	switch block {
	case blockNone, blockBuffering, blockAd, blockLoading:
	default:
		return
	}
	m.block = block
	if block == blockNone {
		m.ignored = false
	}
	if landed {
		m.late = false
	}
	// A title doesn't get shorter than where the group already is: that's an
	// ad's length, and taking it would throw everyone back.
	if duration > 0 && duration < 1e6 && (r.media.Duration == 0 || duration >= r.position(now)) {
		r.media.Duration = duration
	}
	r.update(now)
}

// change swaps the title. Everyone watching follows, and holds the movie until
// their own player has it.
func (r *Room) change(to Media, by *Member, playing bool, now time.Time) {
	r.keepPlace(now)
	r.playing, r.running, r.last = false, false, nil
	place := r.places[to.key()]
	if to.Title == "" || place.Named {
		to.Title, to.Named = place.Title, place.Named
	}
	to.Duration = place.Duration
	r.media = &to
	r.setPosition(place.Position, now)
	for _, m := range r.members {
		m.block, m.ignored, m.late = blockNone, false, false
		if m.Watching && m != by {
			m.block = blockLoading
		}
	}
	r.playing = playing && r.watchers() > 0
	r.update(now)
}

// put is someone choosing a title: it opens paused.
func (r *Room) put(to Media, now time.Time) bool {
	if r.media != nil && r.media.same(to) {
		return false
	}
	r.change(to, nil, false, now)
	r.putAt = now.UnixMilli()
	return true
}

// moved is a watcher's own player going from one title to another. It only
// counts from the title that's on, so when two people move at once the first
// wins and the second follows. A resolved move is Netflix swapping a show's
// link for the episode it opened; that isn't anyone pressing play.
func (r *Room) moved(m *Member, from string, to Media, resolved bool, now time.Time) bool {
	if r.media == nil || r.media.ID != from || r.media.same(to) || !m.Watching {
		return false
	}
	last := r.last
	if resolved {
		to.Picture = r.media.Picture
		if to.Title == "" {
			to.Title = r.media.Title
		}
	}
	r.change(to, m, r.playing || !resolved, now)
	if resolved {
		r.last = last // whoever put the show on still did
	}
	return true
}

func (r *Room) play(now time.Time) bool {
	if r.media == nil || r.playing || r.watchers() == 0 {
		return false
	}
	if d := r.media.Duration; r.over || d > 0 && r.position(now) > d-1 {
		r.setPosition(0, now)
	}
	r.playing = true
	r.update(now)
	return true
}

func (r *Room) pause(now time.Time) bool {
	if !r.playing {
		return false
	}
	r.playing = false
	r.update(now)
	return true
}

func (r *Room) jump(to float64, now time.Time) bool {
	if r.media == nil || to != to || to < 0 || to > 1e6 {
		return false
	}
	r.setPosition(to, now)
	r.keepPlace(now)
	return true
}

// ended stops the room when a title runs out, so nothing autoplays after it.
func (r *Room) ended(id string, now time.Time) bool {
	if r.media == nil || r.media.ID != id || !r.playing {
		return false
	}
	if d := r.media.Duration; d > 0 && r.position(now) < d-atEnd {
		return false
	}
	r.pause(now)
	r.over, r.last = true, nil
	return true
}

func (r *Room) keepPlaying(now time.Time) bool {
	any := false
	for _, m := range r.members {
		if m.holds() {
			m.ignored, any = true, true
		}
	}
	r.update(now)
	return any
}

// setTitle is what the player calls the title that's on. It knows best: it has
// the episode, where the service may only name the show.
func (r *Room) setTitle(id, title string) bool {
	if r.media == nil || r.media.ID != id || title == "" {
		return false
	}
	was := *r.media
	r.media.Title, r.media.Named = title, true
	return *r.media != was
}

// describe fills in what the service says about the title that's on. Its name
// for it beats one read off a browser tab, which may be the page's: "Home".
func (r *Room) describe(id string, about About) bool {
	if r.media == nil || r.media.ID != id {
		return false
	}
	was := *r.media
	if about.Title != "" && !r.media.Named {
		r.media.Title = about.Title
	}
	if about.Picture != "" {
		r.media.Picture = about.Picture
	}
	return *r.media != was
}

// ---- What everyone is told ----

type memberView struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Watching bool   `json:"watching"`
	Muted    bool   `json:"muted"`
	Camera   bool   `json:"camera"`
	Here     bool   `json:"here"`
}

type holdView struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Why  string `json:"why"`
}

type stateView struct {
	T        string       `json:"t"`
	Name     string       `json:"name"`
	Media    *Media       `json:"media"`
	Playing  bool         `json:"playing"`
	Running  bool         `json:"running"`
	Position float64      `json:"position"`
	At       int64        `json:"at"`  // server clock, ms: when Position is true
	Now      int64        `json:"now"` // server clock, ms: when this was sent
	Holds    []holdView   `json:"holds"`
	Members  []memberView `json:"members"`
	Space    int          `json:"space"` // how many more can come in
	Last     *Act         `json:"last"`
	PutAt    int64        `json:"putAt"`
}

func (r *Room) view(now time.Time) stateView {
	v := stateView{
		T: "state", Name: r.name, Playing: r.playing, Running: r.running, Position: r.pos,
		At: r.at.UnixMilli(), Now: now.UnixMilli(),
		Holds: []holdView{}, Members: []memberView{}, Space: maxPeople - len(r.members), Last: r.last, PutAt: r.putAt,
	}
	if r.media != nil {
		m := *r.media
		v.Media = &m
	}
	for _, m := range r.members {
		v.Members = append(v.Members, memberView{m.ID, m.Name, m.Watching, m.Muted, m.Camera, m.here})
		if r.playing && m.holds() {
			v.Holds = append(v.Holds, holdView{m.ID, m.Name, m.block})
		}
	}
	return v
}
