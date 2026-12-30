package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Store is the small file: the room's key and name, what's on, and the group's
// place in each title.
type Store struct {
	path string

	mu    sync.Mutex
	data  saved
	dirty bool
}

type saved struct {
	Key    string           `json:"key"`
	Name   string           `json:"name,omitempty"`
	Media  *Media           `json:"media,omitempty"`
	Places map[string]Place `json:"places"`
}

func OpenStore(path string) (*Store, error) {
	s := &Store{path: path}
	b, err := os.ReadFile(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return nil, err
	default:
		// Starting over on a damaged file would quietly change the room's link.
		if err := json.Unmarshal(b, &s.data); err != nil {
			return nil, fmt.Errorf("%s is damaged: %w", path, err)
		}
	}
	if s.data.Places == nil {
		s.data.Places = map[string]Place{}
	}
	if s.data.Key == "" {
		s.data.Key = strings.ToLower(rand.Text()) // 128 bits or more
		s.dirty = true
	}
	return s, s.Save()
}

func (s *Store) Key() string { return s.data.Key }

// Room is the room as it was left: the last title on, paused where it stopped.
func (s *Store) Room() *Room {
	r := NewRoom()
	r.name = s.data.Name
	r.places = maps.Clone(s.data.Places)
	if m := s.data.Media; m != nil {
		if media, ok := validMedia(m.Service, m.ID); ok {
			media.Title, media.Named, media.Duration, media.Picture = m.Title, m.Named, m.Duration, m.Picture
			r.media = &media
			r.pos = r.places[media.key()].Position
		}
	}
	return r
}

// Dirty copies what needs keeping; Save writes it. They're apart so the disk
// never holds up the room.
func (s *Store) Dirty(r *Room, now time.Time) {
	r.keepPlace(now)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Name = r.name
	if r.media != nil {
		m := *r.media
		s.data.Media = &m
	}
	s.data.Places = maps.Clone(r.places)
	s.dirty = true
}

func (s *Store) Save() error {
	s.mu.Lock()
	if !s.dirty {
		s.mu.Unlock()
		return nil
	}
	b, err := json.MarshalIndent(s.data, "", "  ")
	s.dirty = false
	s.mu.Unlock()
	if err == nil {
		err = writeFile(s.path, b)
	}
	if err != nil {
		s.mu.Lock()
		s.dirty = true
		s.mu.Unlock()
	}
	return err
}

// writeFile replaces the file in one step, so a crash leaves the old one whole.
func writeFile(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".backrow-*") // private to this user
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
