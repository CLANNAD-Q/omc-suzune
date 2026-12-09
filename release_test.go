package main

import (
	"encoding/json"
	"os"
	"testing"
)

// TestRegistryMatchesPluginVersion keeps the store manifest, which is maintained
// by hand, in sync with the version the plugin reports at runtime.
func TestRegistryMatchesPluginVersion(t *testing.T) {
	raw, err := os.ReadFile("registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry struct {
		Plugins []struct {
			ID         string `json:"id"`
			Version    string `json:"version"`
			Repository string `json:"repository"`
		} `json:"plugins"`
	}
	if err := json.Unmarshal(raw, &registry); err != nil {
		t.Fatal(err)
	}
	matches := 0
	for _, plugin := range registry.Plugins {
		if plugin.ID != id {
			continue
		}
		matches++
		if plugin.Version != version {
			t.Fatalf("registry.json version %q does not match plugin version %q", plugin.Version, version)
		}
		if plugin.Repository != "https://github.com/CLANNAD-Q/"+id {
			t.Fatalf("registry.json repository %q does not match the plugin id", plugin.Repository)
		}
	}
	if matches != 1 {
		t.Fatalf("registry.json must contain exactly one %q entry, found %d", id, matches)
	}
}
