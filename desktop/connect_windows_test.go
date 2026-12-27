package main

import (
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

// The key this computer signs in with is for the person using it, and nobody else.
func TestConnectKeyIsMine(t *testing.T) {
	data := t.TempDir()
	if _, err := newConnector(data, nil).deviceKey(); err != nil {
		t.Fatal(err)
	}
	sd, err := windows.GetNamedSecurityInfo(filepath.Join(data, "device.key"), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	// Protected, so it takes nothing from its folder, with one entry: everything, to this person.
	want, err := windows.SecurityDescriptorFromString("D:PAI(A;;FA;;;" + user.User.Sid.String() + ")")
	if err != nil {
		t.Fatal(err)
	}
	if got := sd.String(); got != want.String() && got != "D:P(A;;FA;;;"+user.User.Sid.String()+")" {
		t.Fatalf("device.key lets in %s", got)
	}
}
