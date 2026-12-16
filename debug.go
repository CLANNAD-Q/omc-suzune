package main

import (
	"fmt"
	"os"
	"strings"
)

func (s *service) debugEnabled() bool {
	if s.options.Load().Debug {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(os.Getenv("OMC_SUZUNE_DEBUG"))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

func (s *service) logf(format string, args ...any) {
	if s.debugEnabled() {
		fmt.Fprintf(os.Stderr, "["+id+"] "+format+"\n", args...)
	}
}
