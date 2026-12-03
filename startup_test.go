package main

import (
	"net/http/httptest"
	"testing"
)

func TestAssetRevalidationRequiresAuthentication(t *testing.T) {
	a := testApp(t)
	cookie := loginCookie(t, a)
	for _, path := range []string{"/portal-assets/app.js", "/portal-assets/app.css"} {
		first := request(a, "GET", path, "", cookie, "")
		tag := first.Header().Get("ETag")
		if first.Code != 200 || tag == "" || first.Header().Get("Cache-Control") != "private, no-cache" {
			t.Fatal("asset not revalidatable", path)
		}
		for _, authenticated := range []bool{true, false} {
			r := httptest.NewRequest("GET", path, nil)
			r.Header.Set("If-None-Match", tag)
			if authenticated {
				r.AddCookie(cookie)
			}
			w := httptest.NewRecorder()
			a.ServeHTTP(w, r)
			want := 401
			if authenticated {
				want = 304
			}
			if w.Code != want {
				t.Fatalf("auth=%v got %d want %d", authenticated, w.Code, want)
			}
		}
	}
	if w := request(a, "GET", "/", "", cookie, ""); w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("HTML must not cache")
	}
}
