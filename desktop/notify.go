// Notifications, for Windows toasts and the Linux notification service alike.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

var toasts struct {
	sync.Once
	service *notifications.NotificationService // nil when it couldn't start
}

// startToasts sets the service up at the first notification: on Windows it registers Still in the registry, which
// a hidden or development copy must never do.
func startToasts(clicked func(sid string)) {
	application.InvokeSync(func() { // COM is set up on the main thread
		s := notifications.New()
		s.OnNotificationResponse(func(r notifications.NotificationResult) {
			if r.Error == nil {
				sid, _ := r.Response.UserInfo["sid"].(string)
				clicked(sid)
			}
		})
		if err := s.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
			fmt.Fprintln(os.Stderr, "still: notifications:", err)
			return
		}
		toasts.service = s
	})
}

// mayNotify says whether this copy notifies at all.
func (h *host) mayNotify() bool { return !h.hidden && !h.custom }

func (h *host) notify(ui shell, raw json.RawMessage) (any, error) {
	a := arg[struct{ Title, Body, Sid string }](raw)
	if !h.mayNotify() || ui.win.IsFocused() {
		return true, nil
	}
	toasts.Do(func() {
		startToasts(func(sid string) {
			if ui.win.IsMinimised() {
				ui.win.UnMinimise()
			}
			ui.win.Show()
			ui.win.Focus()
			if sid != "" {
				desk.out.call("open", sid)
			}
		})
	})
	if toasts.service == nil {
		return true, nil
	}
	if a.Title == "" {
		a.Title = "Still"
	}
	return true, toasts.service.SendNotification(notifications.NotificationOptions{
		ID: "still-" + a.Sid, Title: a.Title, Body: a.Body, Data: map[string]any{"sid": a.Sid},
	})
}
