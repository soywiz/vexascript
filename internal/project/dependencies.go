package project

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
)

type Dependency struct {
	Name    string
	Version string
}

type dependencyList []Dependency

func (list *dependencyList) UnmarshalJSON(data []byte) error {
	if len(data) == 0 || data[0] != '{' {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if _, err := decoder.Token(); err != nil {
		return err
	}
	for decoder.More() {
		name, err := decoder.Token()
		if err != nil {
			return err
		}
		var version any
		if err := decoder.Decode(&version); err != nil {
			return err
		}
		if value, ok := version.(string); ok {
			*list = append(*list, Dependency{Name: name.(string), Version: value})
		}
	}
	return nil
}

// RuntimeDependencies finds the nearest package manifest and preserves its dependency order.
func RuntimeDependencies(sourceDir string) (string, []Dependency) {
	for dir := sourceDir; ; dir = filepath.Dir(dir) {
		contents, err := os.ReadFile(filepath.Join(dir, "package.json"))
		if err == nil {
			var manifest *struct {
				Dependencies         dependencyList
				OptionalDependencies dependencyList
				PeerDependencies     dependencyList
			}
			if json.Unmarshal(contents, &manifest) == nil && manifest != nil {
				position := make(map[string]int)
				var dependencies []Dependency
				for _, list := range []dependencyList{manifest.Dependencies, manifest.OptionalDependencies, manifest.PeerDependencies} {
					for _, dependency := range list {
						if i, ok := position[dependency.Name]; ok {
							dependencies[i] = dependency
						} else {
							position[dependency.Name] = len(dependencies)
							dependencies = append(dependencies, dependency)
						}
					}
				}
				return dir, dependencies
			}
		}
		if dir == filepath.Dir(dir) {
			return "", nil
		}
	}
}
