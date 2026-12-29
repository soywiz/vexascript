// Package devserver serves a VexaScript bundle, static assets and live reload.
package devserver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const bundlePath = "/__vexa_bundle__.js"
const reloadPath = "/__vexa_live_reload"

type Mapping struct {
	From string
	To   string
}

type Options struct {
	Root        string
	Entry       string
	Port        int
	Mappings    []Mapping
	Bundle      func() (Bundle, error)
	OnListening func(int)
	OnBundle    func()
}

type Bundle struct {
	Code  string
	Files []string
}

type version struct {
	Modified time.Time
	Size     int64
}

func fileVersion(path string) version {
	if stat, err := os.Stat(path); err == nil {
		return version{stat.ModTime(), stat.Size()}
	}
	return version{}
}

func fileVersions(paths []string) map[string]version {
	versions := make(map[string]version, len(paths))
	for _, path := range paths {
		versions[path] = fileVersion(path)
	}
	return versions
}

type publication struct {
	code    string
	version int
	updated chan struct{}
}

type session struct {
	options Options
	mu      sync.Mutex
	current publication
}

func Listen(ctx context.Context, options Options) error {
	entryVersion := fileVersion(options.Entry)
	bundle, err := options.Bundle()
	if err != nil {
		return err
	}
	s := session{options: options, current: publication{code: bundle.Code, version: 1, updated: make(chan struct{})}}
	listener, err := availablePort(options.Port)
	if err != nil {
		return err
	}
	defer listener.Close()
	server := http.Server{Handler: &s, ReadHeaderTimeout: 10 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	defer server.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	versions := fileVersions(bundle.Files)
	versions[options.Entry] = entryVersion
	options.OnListening(listener.Addr().(*net.TCPAddr).Port)
	if options.OnBundle != nil {
		options.OnBundle()
	}
	go s.watch(ctx, versions)
	go func() {
		<-ctx.Done()
		_ = server.Close()
	}()
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func availablePort(port int) (net.Listener, error) {
	for {
		listener, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
		if !errors.Is(err, syscall.EADDRINUSE) || port == 0 || port == 65535 {
			return listener, err
		}
		port++
	}
}

func (s *session) snapshot() publication {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.current
}

func (s *session) watch(ctx context.Context, versions map[string]version) {
	poll := time.NewTicker(40 * time.Millisecond)
	defer poll.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-poll.C:
			current := make(map[string]version, len(versions))
			for path := range versions {
				current[path] = fileVersion(path)
			}
			if maps.Equal(versions, current) {
				continue
			}
			versions = current
			bundle, err := s.options.Bundle()
			if err != nil {
				continue
			}
			versions = fileVersions(bundle.Files)
			for path, previous := range current {
				if _, exists := versions[path]; exists {
					versions[path] = previous
				}
			}

			if s.options.OnBundle != nil {
				s.options.OnBundle()
			}
			s.mu.Lock()
			close(s.current.updated)
			s.current = publication{code: bundle.Code, version: s.current.version + 1, updated: make(chan struct{})}
			s.mu.Unlock()
		}
	}
}

func (s *session) stream(w http.ResponseWriter, req *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		respond(w, http.StatusInternalServerError, "text/plain; charset=utf-8", []byte("Live reload is unavailable"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Connection", "keep-alive")
	current := s.snapshot()
	event := "ready"
	for {
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %d\n\n", event, current.version); err != nil {
			return
		}
		flusher.Flush()
		select {
		case <-req.Context().Done():
			return
		case <-current.updated:
			current = s.snapshot()
			event = "reload"
		}
	}
}

var contentTypes = map[string]string{
	".css":  "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".mjs":  "text/javascript; charset=utf-8",
	".svg":  "image/svg+xml",
	".txt":  "text/plain; charset=utf-8",
}

func (s *session) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	switch {
	case strings.HasPrefix(req.URL.Path, reloadPath):
		s.stream(w, req)
		return
	case strings.HasPrefix(req.URL.Path, bundlePath):
		respond(w, http.StatusOK, contentTypes[".js"], []byte(s.snapshot().code))
		return
	}
	name := strings.TrimPrefix(req.URL.Path, "/")
	if name == "" {
		name = "index.html"
	}
	if !filepath.IsLocal(filepath.FromSlash(name)) {
		respond(w, http.StatusForbidden, "text/plain; charset=utf-8", []byte("Forbidden"))
		return
	}
	data, extension, err := s.asset(name, req.URL.Path != "/")
	if err != nil {
		respond(w, http.StatusNotFound, "text/plain; charset=utf-8", []byte("Not found"))
		return
	}
	if extension == ".html" {
		entry, _ := filepath.Rel(s.options.Root, s.options.Entry)
		data = []byte(Inject(string(data), filepath.ToSlash(entry)))
	}
	contentType := contentTypes[extension]
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	respond(w, http.StatusOK, contentType, data)
}

func (s *session) asset(name string, public bool) ([]byte, string, error) {
	for _, mapping := range s.options.Mappings {
		if name != mapping.To && !strings.HasPrefix(name, mapping.To+"/") {
			continue
		}
		info, err := os.Stat(mapping.From)
		if err != nil {
			continue
		}
		if info.IsDir() {
			return readAsset(mapping.From, strings.TrimPrefix(strings.TrimPrefix(name, mapping.To), "/"))
		}
		if name == mapping.To {
			data, err := os.ReadFile(mapping.From)
			return data, strings.ToLower(filepath.Ext(mapping.From)), err
		}
	}
	if public {
		if data, extension, err := readAsset(filepath.Join(s.options.Root, "public"), name); err == nil {
			return data, extension, nil
		}
	}
	return readAsset(s.options.Root, name)
}

func readAsset(dir, name string) ([]byte, string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, "", err
	}
	defer root.Close()
	file, err := root.Open(filepath.FromSlash(name))
	if err != nil && filepath.Ext(name) == "" {
		name += ".html"
		file, err = root.Open(filepath.FromSlash(name))
	}
	if err != nil {
		return nil, "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", os.ErrNotExist
	}
	data, err := io.ReadAll(file)
	return data, strings.ToLower(filepath.Ext(name)), err
}

func respond(w http.ResponseWriter, status int, contentType string, data []byte) {
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

const liveReload = `<script>(() => {  const source = new EventSource("/__vexa_live_reload");  source.addEventListener("reload", () => window.location.reload());})();</script>`

func Inject(html, relativeEntry string) string {
	html = strings.ReplaceAll(html, "%VEXA_ENTRYPOINT%", bundlePath)
	for _, entry := range []string{"/" + relativeEntry, relativeEntry, "./" + relativeEntry} {
		for _, quote := range []string{`"`, "'"} {
			html = strings.ReplaceAll(html, "src="+quote+entry+quote, "src="+quote+bundlePath+quote)
		}
	}
	for _, end := range []string{"</body>", "</html>"} {
		if strings.Contains(html, end) {
			return strings.Replace(html, end, liveReload+end, 1)
		}
	}
	return html + liveReload
}
