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
	type directory struct {
		path     string
		children []*directory
		files    []string
	}
	var stack []*directory
	for _, path := range roots {
		stack = append(stack, &directory{path: path})
	}
	// Batch across parents while keeping each worker's results private.
	queue := append([]*directory(nil), stack...)
	for len(queue) > 0 {
		batch := queue[:min(len(queue), 64)]
		readWorkspaceBatch(len(batch), func(i int) {
			current := batch[i]
			entries, err := os.ReadDir(current.path)
			if err != nil {
				return
			}
			for _, entry := range entries {
				name := entry.Name()
				if name == "node_modules" || strings.HasPrefix(name, ".") {
					continue
				}
				if entry.IsDir() {
					current.children = append(current.children, &directory{path: filepath.Join(current.path, name)})
				} else if entry.Type().IsRegular() && filepath.Ext(name) == ".vx" {
					current.files = append(current.files, filepath.Join(current.path, name))
				}
			}
		})
		queue = queue[len(batch):]
		for _, current := range batch {
			queue = append(queue, current.children...)
		}
	}

	// Depth-first order breaks ties between extension providers.
	var files []string
	for len(stack) > 0 {
		current := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		files = append(files, current.files...)
		stack = append(stack, current.children...)
	}
	return files
}
