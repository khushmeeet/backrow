package main

import (
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

// clock is a room with a hand-wound clock.
type clock struct {
	*Room
	t   *testing.T
	now time.Time
}

func newClock(t *testing.T) *clock {
	return &clock{NewRoom(), t, time.Unix(1_800_000_000, 0)}
}

func (c *clock) wait(s float64) { c.now = c.now.Add(time.Duration(s * float64(time.Second))) }

func (c *clock) join(name string) *Member {
	c.t.Helper()
	m, err := c.enter(name, "token-"+name, name)
	if err != nil {
		c.t.Fatal(err)
	}
	return m
}

// watcher is in the room with the movie open and ready.
func (c *clock) watcher(name string) *Member {
	m := c.join(name)
	c.watch(m, true, c.now)
	c.status(m, c.media.ID, blockNone, true, 0, c.now)
	return m
}

func (c *clock) at(want float64) {
	c.t.Helper()
	if got := c.position(c.now); !(math.Abs(got-want) <= 0.01) { // so NaN fails too
		c.t.Fatalf("position = %.2f, want %.2f", got, want)
	}
}

func (c *clock) isRunning(want bool) {
	c.t.Helper()
	if c.running != want {
		c.t.Fatalf("running = %v, want %v", c.running, want)
	}
}

var (
	film  = Media{Service: "netflix", ID: "80000001"}
	film2 = Media{Service: "netflix", ID: "80000002"}
	clip  = Media{Service: "youtube", ID: "aaaaaaaaaaa"}
)

const lead = 0.25

func TestTitleOpensPausedAndOnePersonIsEnough(t *testing.T) {
	c := newClock(t)
	c.join("Sam") // in the room, not watching
	c.put(film, c.now)
	c.isRunning(false)
	if c.play(c.now) {
		t.Fatal("played with nobody watching")
	}
	c.watcher("Ana")
	c.play(c.now)
	c.isRunning(true)
	if c.play(c.now) {
		t.Fatal("played what was already playing")
	}
	c.wait(10 + lead)
	c.at(10)
}

func TestNobodyWatchesNothing(t *testing.T) {
	c := newClock(t)
	ana := c.join("Ana")
	c.watch(ana, true, c.now)
	if ana.Watching {
		t.Fatal("watching with nothing on")
	}
}

func TestAnyoneCanLeave(t *testing.T) {
	c := newClock(t)
	ana, sam := c.join("Ana"), c.join("Sam")
	c.leave(ana, c.now) // the first one in
	c.leave(ana, c.now) // already gone
	if len(c.members) != 1 || c.members[0] != sam {
		t.Fatalf("%d people left in the room, want only Sam", len(c.members))
	}
}

func TestSixPeopleAtMost(t *testing.T) {
	c := newClock(t)
	for i := range maxPeople {
		c.join(fmt.Sprint("p", i))
	}
	if _, err := c.enter("x", "x", "Seventh"); err != errFull {
		t.Fatalf("err = %v, want full", err)
	}
	if c.view(c.now).Space != 0 {
		t.Fatal("the room doesn't say it's full")
	}
}

func TestBufferingAndAdsHoldTheMovie(t *testing.T) {
	for _, why := range []string{blockBuffering, blockAd} {
		c := newClock(t)
		c.put(film, c.now)
		c.watcher("Ana")
		sam := c.watcher("Sam")
		c.play(c.now)
		c.wait(20 + lead)

		c.status(sam, film.ID, why, false, 0, c.now)
		c.isRunning(false)
		h := c.view(c.now).Holds
		if len(h) != 1 || h[0].Name != "Sam" || h[0].Why != why {
			t.Fatalf("holds = %+v", h)
		}
		c.wait(30)
		c.at(20)

		c.status(sam, film.ID, blockNone, true, 0, c.now)
		c.isRunning(true)
		c.wait(5 + lead)
		c.at(25)
	}
}

func TestKeepPlayingLastsUntilTheyCatchUp(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	c.watcher("Ana")
	sam := c.watcher("Sam")
	c.play(c.now)
	c.status(sam, film.ID, blockAd, false, 0, c.now)
	c.keepPlaying(c.now)
	c.isRunning(true)
	c.status(sam, film.ID, blockBuffering, false, 0, c.now) // still the same absence
	c.isRunning(true)
	c.status(sam, film.ID, blockNone, true, 0, c.now)
	c.status(sam, film.ID, blockAd, false, 0, c.now) // a new one
	c.isRunning(false)
}

func TestLateArrivalNeverHoldsUntilTheyLand(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	c.watcher("Ana")
	c.play(c.now)
	c.wait(60 + lead)
	late := c.join("Late")
	c.watch(late, true, c.now)
	c.status(late, film.ID, blockAd, false, 0, c.now)
	c.isRunning(true)
	c.status(late, film.ID, blockNone, true, 0, c.now)
	c.at(60)
	c.status(late, film.ID, blockBuffering, true, 0, c.now)
	c.isRunning(false)
}

func TestJoiningAPausedMovieIsNotLate(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	c.watcher("Ana")
	sam := c.join("Sam")
	c.watch(sam, true, c.now)
	c.play(c.now)
	c.isRunning(false) // it waits for Sam, whose player hasn't said a thing yet
	c.status(sam, film.ID, blockBuffering, false, 0, c.now)
	c.isRunning(false)
	c.status(sam, film.ID, blockNone, true, 0, c.now)
	c.isRunning(true)
}

func TestLateArrivalDuringAHoldNeverHolds(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	c.watcher("Ana")
	sam := c.watcher("Sam")
	c.play(c.now)
	c.status(sam, film.ID, blockAd, false, 0, c.now)
	c.isRunning(false)
	late := c.join("Late")
	c.watch(late, true, c.now)
	c.status(late, film.ID, blockAd, false, 0, c.now)
	c.status(sam, film.ID, blockNone, true, 0, c.now)
	c.isRunning(true)
}

func TestAnAdsLengthDoesNotMoveTheRoom(t *testing.T) {
	c := newClock(t)
	c.put(clip, c.now)
	ana := c.watcher("Ana")
	c.status(ana, clip.ID, blockNone, true, 3600, c.now)
	c.jump(1200, c.now)
	c.play(c.now)
	c.wait(lead)
	c.status(ana, clip.ID, blockAd, true, 15, c.now)
	c.at(1200)
	if p := c.places[clip.key()].Position; math.Abs(p-1200) > 0.01 {
		t.Fatalf("the saved place = %.1f", p)
	}
}

// Early on an ad's length can't be told apart, but the real one puts it right.
func TestAWrongLengthIsPutRight(t *testing.T) {
	c := newClock(t)
	c.put(clip, c.now)
	ana := c.watcher("Ana")
	c.status(ana, clip.ID, blockNone, true, 15, c.now)
	c.play(c.now)
	c.wait(3 + lead)
	c.status(ana, clip.ID, blockNone, true, 3600, c.now)
	c.wait(60)
	c.at(63)
}

func TestLastWatcherLeavingPausesAndKeepsThePlace(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	ana, sam := c.watcher("Ana"), c.watcher("Sam")
	c.play(c.now)
	c.wait(100 + lead)
	c.watch(sam, false, c.now)
	c.isRunning(true)
	c.wait(20)
	c.watch(ana, false, c.now)
	c.wait(500)
	c.at(120)
	c.watch(ana, true, c.now)
	c.isRunning(false) // stays paused until someone presses play

	c.put(clip, c.now)
	c.at(0)
	c.put(film, c.now)
	c.at(120)
}

func TestNextEpisodeMovesEveryoneAndWaitsForThem(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	ana, sam := c.watcher("Ana"), c.watcher("Sam")
	c.play(c.now)
	c.wait(1000)
	if !c.moved(ana, film.ID, film2, false, c.now) {
		t.Fatal("didn't move")
	}
	if c.moved(sam, film.ID, clip, false, c.now) {
		t.Fatal("a second move from the old title counted")
	}
	c.isRunning(false)
	c.at(0)
	c.status(sam, film.ID, blockNone, true, 0, c.now) // late news about the old title
	c.isRunning(false)
	c.status(sam, film2.ID, blockNone, false, 0, c.now)
	c.isRunning(true)
}

func TestChoosingAnotherTitleInThePlayerPlaysIt(t *testing.T) {
	c := newClock(t)
	first := film
	first.Title = "The first one"
	c.put(first, c.now)
	ana := c.watcher("Ana")
	c.moved(ana, film.ID, film2, false, c.now) // while paused
	c.isRunning(true)
	if c.media.Title != "" {
		t.Fatalf("it's called %q, which is the title before it", c.media.Title)
	}
	c.moved(ana, film2.ID, film, true, c.now) // a swap doesn't stop it either
	c.isRunning(true)
}

func TestLateNewsAboutTheLastTitleChangesNothing(t *testing.T) {
	c := newClock(t)
	if c.setTitle(film.ID, "Too early") || c.describe(film.ID, About{Title: "Too early"}) {
		t.Fatal("named a title with nothing on")
	}
	c.put(clip, c.now)
	ana := c.watcher("Ana")
	c.status(ana, clip.ID, blockNone, true, 100, c.now)
	c.play(c.now)
	c.wait(98 + lead) // near enough to the end to stop there
	if c.ended(film.ID, c.now) {
		t.Fatal("another title's end stopped this one")
	}
	c.isRunning(true)

	if !c.setTitle(clip.ID, "A clip") {
		t.Fatal("wasn't named")
	}
	for _, late := range []struct{ id, title string }{{film.ID, "A film"}, {clip.ID, ""}, {clip.ID, "A clip"}} {
		if c.setTitle(late.id, late.title) || c.media.Title != "A clip" {
			t.Fatalf("after %+v it's called %q", late, c.media.Title)
		}
	}
}

func TestWhoDidItIsForgottenOnceItWasNobody(t *testing.T) {
	for what, happens := range map[string]func(*clock, *Member){
		"the last watcher left": func(c *clock, m *Member) { c.watch(m, false, c.now) },
		"another title came on": func(c *clock, _ *Member) { c.put(clip, c.now) },
		"it ran out":            func(c *clock, _ *Member) { c.ended(film.ID, c.now) },
	} {
		c := newClock(t)
		c.put(film, c.now)
		ana := c.watcher("Ana")
		c.play(c.now)
		c.last = &Act{Name: "Ana", What: "play"}
		happens(c, ana)
		if v := c.view(c.now); v.Last != nil || v.Playing {
			t.Errorf("after %s: playing %v, last %+v", what, v.Playing, v.Last)
		}
	}
}

func TestThePlayerKnowsBestWhatATitleIsCalled(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	if !c.describe(film.ID, About{"A Show", "https://1.nflxso.net/a.jpg"}) || c.media.Title != "A Show" {
		t.Fatalf("looked up, and it's %+v", c.media)
	}
	if !c.setTitle(film.ID, "A Show · E3") {
		t.Fatal("the player couldn't say which episode")
	}
	// Netflix answers for an episode with its show.
	if c.describe(film.ID, About{"A Show", "https://1.nflxso.net/a.jpg"}) || c.media.Title != "A Show · E3" {
		t.Fatalf("looked up again, and it's called %q", c.media.Title)
	}
	// Nor when the episode is put on another day, whatever the browser tab says.
	c.put(clip, c.now)
	c.put(Media{Service: "netflix", ID: film.ID, Title: "Home"}, c.now)
	if c.describe(film.ID, About{Title: "A Show"}) || c.media.Title != "A Show · E3" {
		t.Fatalf("put on again, and it's called %q", c.media.Title)
	}
	// A browser tab's name is only a stopgap.
	c.put(Media{Service: "netflix", ID: film2.ID, Title: "Home"}, c.now)
	if !c.describe(film2.ID, About{Title: "A Film"}) || c.media.Title != "A Film" {
		t.Fatalf("looked up, and it's still called %q", c.media.Title)
	}
}

func TestOnlyPuttingATitleOnInvitesPeople(t *testing.T) {
	c := newClock(t)
	if v := c.view(c.now); v.PutAt != 0 {
		t.Fatalf("with nothing on: %d", v.PutAt)
	}
	c.put(film, c.now)
	put := c.view(c.now).PutAt
	if put != c.now.UnixMilli() {
		t.Fatalf("put on at %d, want %d", put, c.now.UnixMilli())
	}
	ana := c.watcher("Ana")
	c.wait(5)
	c.moved(ana, film.ID, film2, true, c.now)  // Netflix finds the episode
	c.moved(ana, film2.ID, film, false, c.now) // the next one starts
	if got := c.view(c.now).PutAt; got != put {
		t.Fatalf("moving on counts as putting it on: %d, want %d", got, put)
	}
}

func TestTheRoomsName(t *testing.T) {
	c := newClock(t)
	for in, want := range map[string]string{
		"  Movie   crew ":       "Movie crew",
		"":                      "",
		strings.Repeat("é", 60): strings.Repeat("é", longestRoomName),
	} {
		c.rename(in)
		if got := c.view(c.now).Name; got != want {
			t.Errorf("%q became %q, want %q", in, got, want)
		}
	}
}

func TestNetflixSwappingAShowForAnEpisodeDoesNotPressPlay(t *testing.T) {
	c := newClock(t)
	show := film
	show.Title, show.Picture = "A Show", "https://1.nflxso.net/a.jpg"
	c.put(show, c.now)
	c.last = &Act{Name: "Sam", What: "put"}
	ana := c.watcher("Ana")
	c.moved(ana, film.ID, film2, true, c.now)
	c.isRunning(false)
	if c.media.ID != film2.ID || c.media.Title != "A Show" || c.media.Picture != show.Picture {
		t.Fatalf("media = %+v", c.media)
	}
	if c.last == nil || c.last.Name != "Sam" {
		t.Fatalf("Sam put it on, and the room says %+v", c.last)
	}
}

func TestEndingStopsAndStartsOver(t *testing.T) {
	c := newClock(t)
	c.put(clip, c.now)
	ana := c.watcher("Ana")
	c.status(ana, clip.ID, blockNone, true, 100, c.now)
	c.play(c.now)
	c.wait(50)
	if c.ended(clip.ID, c.now) {
		t.Fatal("ended halfway through")
	}
	c.wait(49.9)
	c.ended(clip.ID, c.now)
	c.isRunning(false)
	if p := c.places[clip.key()].Position; p != 0 {
		t.Fatalf("a finished title is remembered at %.1f", p)
	}
	c.play(c.now)
	c.wait(1 + lead)
	c.at(1)
}

// Players run a little ahead of the room, so a title can end before the room
// thinks it has.
func TestPlayStartsOverHoweverEarlyTheEndCame(t *testing.T) {
	c := newClock(t)
	c.put(clip, c.now)
	ana := c.watcher("Ana")
	c.status(ana, clip.ID, blockNone, true, 100, c.now)
	c.play(c.now)
	c.wait(97 + lead)
	if !c.ended(clip.ID, c.now) {
		t.Fatal("didn't end")
	}
	c.at(97)
	c.play(c.now)
	c.at(0)

	// Going back first means they want that part, and so does stopping there.
	c.wait(97 + lead)
	c.ended(clip.ID, c.now)
	c.jump(96, c.now)
	c.play(c.now)
	c.at(96)
	c.wait(1 + lead)
	c.pause(c.now)
	c.play(c.now)
	c.at(97)
}

func TestDroppedConnectionNeverHoldsAndCanComeBack(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	c.watcher("Ana")
	sam := c.watcher("Sam")
	c.play(c.now)
	c.status(sam, film.ID, blockBuffering, false, 0, c.now)
	c.isRunning(false)
	c.dropped(sam, c.now)
	c.isRunning(true)
	if c.resume("token-Sam", c.now) != sam || !sam.Watching {
		t.Fatal("lost their seat")
	}
	if c.resume("", c.now) != nil {
		t.Fatal("an empty token got someone's seat")
	}
}

func TestJumpWhilePlayingAndPaused(t *testing.T) {
	c := newClock(t)
	c.put(film, c.now)
	c.watcher("Ana")
	c.jump(300, c.now)
	c.at(300)
	c.play(c.now) // its length isn't known, which doesn't make it finished
	c.wait(10 + lead)
	c.at(310)
	c.jump(30, c.now)
	c.wait(5 + lead)
	c.at(35)
	c.jump(math.NaN(), c.now)
	c.jump(-4, c.now)
	c.at(35)
}

func TestOnlySoManyPlacesAreKept(t *testing.T) {
	c := newClock(t)
	for i := range maxPlaces + 1 {
		c.wait(1)
		c.put(Media{Service: "netflix", ID: fmt.Sprint(80000000 + i)}, c.now)
		c.jump(100, c.now)
	}
	if len(c.places) != maxPlaces {
		t.Fatalf("%d places kept, want %d", len(c.places), maxPlaces)
	}
	if _, ok := c.places["netflix:80000000"]; ok {
		t.Error("the oldest place was kept")
	}
	for _, id := range []int{80000001, 80000000 + maxPlaces} {
		if p := c.places[fmt.Sprint("netflix:", id)].Position; p != 100 {
			t.Errorf("the place in %d = %.1f, want 100", id, p)
		}
	}
}

func TestParseLink(t *testing.T) {
	for link, want := range map[string]string{
		"https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x&t=3s": "youtube:dQw4w9WgXcQ",
		"https://youtu.be/dQw4w9WgXcQ?si=abc":                     "youtube:dQw4w9WgXcQ",
		"m.youtube.com/watch?v=dQw4w9WgXcQ":                       "youtube:dQw4w9WgXcQ",
		"https://www.youtube.com/shorts/dQw4w9WgXcQ":              "youtube:dQw4w9WgXcQ",
		"https://www.youtube.com/live/dQw4w9WgXcQ?x=1":            "youtube:dQw4w9WgXcQ",
		" https://www.netflix.com/watch/80057281?trackId=1 ":      "netflix:80057281",
		"https://www.netflix.com/title/80057281":                  "netflix:80057281",
		"https://www.netflix.com/gb-en/title/80057281":            "netflix:80057281",
		"https://www.netflix.com/browse?jbv=80057281":             "netflix:80057281",
		"https://www.netflix.com/browse":                          "",
		"https://notyoutube.com/watch?v=dQw4w9WgXcQ":              "",
		"https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ":    "",
		"javascript://youtube.com/watch?v=dQw4w9WgXcQ":            "",
		"https://www.youtube.com/watch?v=../../evil0":             "",
		"hello": "",
		"":      "",
	} {
		m, ok := parseLink(link)
		got := ""
		if ok {
			got = m.key()
		}
		if got != want {
			t.Errorf("parseLink(%q) = %q, want %q", link, got, want)
		}
	}
}

func TestNetflixTitle(t *testing.T) {
	for page, want := range map[string]string{
		`<title data-rh="true">Watch Stranger Things | Netflix Official Site</title>`: "Stranger Things",
		`<title>Netflix</title>`: "",
		``:                       "",
	} {
		if got := netflixTitle(page); got != want {
			t.Errorf("netflixTitle(%q) = %q, want %q", page, got, want)
		}
	}
}
