package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestQuantAuthenticationAndProxy(t *testing.T) {
	a := testApp(t)
	hits := 0
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if _, err := r.Cookie("portal_session"); err == nil {
			t.Error("portal credential leaked upstream")
		}
		if r.URL.Path != "/quant/_stcore/upload_file/x" || r.URL.RawQuery != "test=1" {
			t.Error("path not preserved", r.URL)
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("authorization leaked")
		}
		b, _ := io.ReadAll(r.Body)
		w.Write(b)
	}))
	defer backend.Close()
	t.Setenv("QUANT_URL", backend.URL)
	for _, path := range []string{"/quant/_stcore/stream", "/quant/media/report.zip", "/quant/_stcore/upload_file/x"} {
		if w := request(a, "GET", path, "", nil, ""); w.Code != 401 {
			t.Fatal("unauthenticated access", path, w.Code)
		}
	}
	if w := request(a, "GET", "/quant/", "", nil, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "/portal-assets/access.js") {
		t.Fatal(w.Code)
	}
	c := loginCookie(t, a)
	if w := request(a, "POST", "/quant/_stcore/upload_file/x?test=1", "payload", c, "https://evil.test"); w.Code != 403 {
		t.Fatal("CSRF", w.Code)
	}
	r := httptest.NewRequest("GET", "/quant/_stcore/stream", nil)
	r.AddCookie(c)
	r.Header.Set("Upgrade", "websocket")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("websocket origin bypass")
	}
	w = request(a, "POST", "/quant/_stcore/upload_file/x?test=1", "payload", c, a.origin)
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != "payload" || hits != 1 {
		t.Fatal(w.Code, w.Body.String(), hits)
	}
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if w := request(a, "GET", "/quant/media/report.zip", "", c, ""); w.Code != 401 {
		t.Fatal("expired session accepted")
	}
}
