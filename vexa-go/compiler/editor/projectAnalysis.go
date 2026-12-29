package editor

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// Each worker writes only its own slots. Callers consume the results in
// source order after all workers finish.
func readWorkspaceBatch(count int, read func(int)) {
	workers := min(4, runtime.GOMAXPROCS(0), count)
	load := func(start int) {
		for i := start; i < count; i += workers {
			read(i)
		}
	}
	var wg sync.WaitGroup
	for i := 1; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			load(i)
		}()
	}
	load(0)
	wg.Wait()
}

func workspaceSources(roots []string) []string {
	return appendWorkspaceSources(nil, roots)
}

// Read siblings together but visit them in the same depth-first order as
// the directory stack. That order breaks ties between extension providers.
func appendWorkspaceSources(files, dirs []string) []string {
	for len(dirs) > 0 {
		start := max(0, len(dirs)-64)
		batch := dirs[start:]
		dirs = dirs[:start]
		entries := make([][]os.DirEntry, len(batch))
		readWorkspaceBatch(len(batch), func(i int) {
			if found, err := os.ReadDir(batch[i]); err == nil {
				entries[i] = found
			}
		})
		for i := len(batch) - 1; i >= 0; i-- {
			var children []string
			for _, entry := range entries[i] {
				name := entry.Name()
				if name == "node_modules" || strings.HasPrefix(name, ".") {
					continue
				}
				if entry.IsDir() {
					children = append(children, filepath.Join(batch[i], name))
				} else if entry.Type().IsRegular() && filepath.Ext(name) == ".vx" {
					files = append(files, filepath.Join(batch[i], name))
				}
			}
			entries[i] = nil
			if len(children) > 0 {
				files = appendWorkspaceSources(files, children)
			}
		}
	}
	return files
}
