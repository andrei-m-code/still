package keys

// Fingerprint is the pin cut short and grouped, for a person to compare by eye.
func Fingerprint(pin string) string {
	if len(pin) < 16 {
		return pin
	}
	return pin[:4] + " " + pin[4:8] + " " + pin[8:12] + " " + pin[12:16]
}
