package main

import (
	"archive/zip"
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
)

const version = "0.5.0"

//go:embed extension
var extensionFiles embed.FS

// extension builds the package for one browser. The code is the same in both;
// only the manifest differs. The room's address is written in, so the
// extension can't be pointed at any other site.
func extension(browser string, room *url.URL) (map[string][]byte, error) {
	files := map[string][]byte{}
	err := fs.WalkDir(extensionFiles, "extension", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := extensionFiles.ReadFile(p)
		rel, _ := filepath.Rel("extension", p)
		files[filepath.ToSlash(rel)] = b
		return err
	})
	if err != nil {
		return nil, err
	}

	// Safari doesn't take a port in these, and without one all ports match;
	// the scripts check the full address themselves.
	roomPattern := room.Scheme + "://" + room.Hostname() + "/*"
	icons := map[string]string{"16": "icons/16.png", "32": "icons/32.png", "48": "icons/48.png", "128": "icons/128.png"}
	m := map[string]any{
		"manifest_version": 3,
		"name":             "Backrow",
		"version":          version,
		"description":      "Watch Netflix and YouTube in step with your friends in your Backrow room.",
		"icons":            icons,
		"action":           map[string]any{"default_title": "Put this on in Backrow", "default_icon": icons},
		"permissions":      []string{"scripting", "storage"},
		"host_permissions": []string{"https://*.netflix.com/*", "https://*.youtube.com/*", roomPattern},
		"content_scripts": []any{map[string]any{
			"matches": []string{roomPattern},
			"js":      []string{"config.js", "room.js"},
			"run_at":  "document_start",
		}},
	}
	switch browser {
	case "chrome":
		m["minimum_chrome_version"] = "116"
		m["background"] = map[string]any{"service_worker": "background.js"}
	case "safari":
		m["browser_specific_settings"] = map[string]any{"safari": map[string]any{"strict_min_version": "18.0"}}
		// The same files background.js imports for itself in Chrome.
		m["background"] = map[string]any{"scripts": []string{"config.js", "media.js", "background.js"}}
	default:
		return nil, fmt.Errorf("no package for %q", browser)
	}
	if files["manifest.json"], err = json.MarshalIndent(m, "", "  "); err != nil {
		return nil, err
	}
	origin, _ := json.Marshal(room.Scheme + "://" + room.Host)
	files["config.js"] = fmt.Appendf(nil, "// Written when the package is built: the only room this extension talks to.\nglobalThis.BACKROW_ROOM = %s;\n", origin)
	return files, nil
}

func zipFiles(files map[string][]byte) ([]byte, error) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	names := []string{}
	for n := range files {
		names = append(names, n)
	}
	slices.Sort(names)
	for _, n := range names {
		w, err := z.Create(n)
		if err != nil {
			return nil, err
		}
		if _, err := w.Write(files[n]); err != nil {
			return nil, err
		}
	}
	err := z.Close()
	return buf.Bytes(), err
}

// writeExtensions puts an unpacked folder and a zip for each browser in dir.
func writeExtensions(dir string, room *url.URL) error {
	for _, b := range []string{"chrome", "safari"} {
		files, err := extension(b, room)
		if err != nil {
			return err
		}
		for n, data := range files {
			p := filepath.Join(dir, "backrow-"+b, filepath.FromSlash(n))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(p, data, 0o644); err != nil {
				return err
			}
		}
		z, err := zipFiles(files)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, "backrow-"+b+".zip"), z, 0o644); err != nil {
			return err
		}
	}
	return nil
}
