package main

import (
	"fmt"
	"os"
	"strings"
)

// logf writes diagnostics to stderr only when OMC_SUZUNE_DEBUG is enabled.
// CPA captures plugin stderr in its own log, so this stays silent by default.
func logf(format string, args ...any) {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("OMC_SUZUNE_DEBUG"))) {
	case "1", "true", "yes", "on":
		fmt.Fprintf(os.Stderr, "["+id+"] "+format+"\n", args...)
	}
}
