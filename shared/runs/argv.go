package runs

import (
	"path/filepath"
	"strings"
)

// forWindows turns what the app asks to run, said as for a Unix system, into what Windows takes.
func forWindows(argv []string) ([]string, error) {
	argv = append([]string(nil), argv...)
	argv[0] = filepath.FromSlash(argv[0])
	head, err := Launch(argv[0]) // an npm launcher becomes what it starts
	if err != nil {
		return nil, err
	}
	argv = append(head, argv[1:]...)
	// PowerShell's words for a shell of one's own (`-l`) and for a command to run (`-c`).
	if base := strings.ToLower(filepath.Base(argv[0])); base == "powershell.exe" || base == "pwsh.exe" {
		switch {
		case len(argv) == 2 && argv[1] == "-l":
			return []string{argv[0], "-NoLogo"}, nil
		case len(argv) == 3 && argv[1] == "-c":
			return []string{argv[0], "-NoLogo", "-Command", argv[2]}, nil
		}
	}
	return argv, nil
}
