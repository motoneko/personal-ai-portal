package main

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const accountPath = "/portal-api/books/account"
const bindBook = `{"email":"reader@example.org","password":"fixture secret","origins":["https://library.example","https://backup.example"]}`
const sampleSearch = `{"source":"zlibrary","query":"Sample"}`

func accountApp(t *testing.T) (*app, *http.Cookie) {
	t.Helper()
	t.Setenv("PORTAL_ZLIBRARY_ORIGIN", "")
	t.Setenv("PORTAL_ZLIBRARY_SECRET", strings.Repeat("ab", 32))
	t.Setenv("PORTAL_ZLIBRARY_ORIGINS", "https://library.example,https://backup.example")
	a := testApp(t)
	return a, loginCookie(t, a)
}

func checkPrivate(t *testing.T, data string) {
	t.Helper()
	for _, v := range []string{"fixture secret", "reader@example.org", "fixture-key", "upstream-error", "remix_user"} {
		if strings.Contains(data, v) {
			t.Error("private account data exposed")
		}
	}
}

func checkBookCookies(t *testing.T, r *http.Request) {
	t.Helper()
	if r.URL.Path == "/eapi/info/domains" || r.URL.Path == "/eapi/user/login" {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Remix-Userid") != "" || r.Header.Get("Remix-Userkey") != "" {
			t.Error("session forwarded during discovery or login")
		}
		return
	}
	id, idErr := r.Cookie("remix_userid")
	key, keyErr := r.Cookie("remix_userkey")
	if len(r.Cookies()) != 2 || idErr != nil || keyErr != nil || id.Value == "" || key.Value == "" ||
		id.Value != r.Header.Get("Remix-Userid") || key.Value != r.Header.Get("Remix-Userkey") {
		t.Error("expected only the matching session cookie pair")
	}
}

func TestBookAccount(t *testing.T) {
	a, c := accountApp(t)
	a.sources.transport = sourceTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected network call")
		return nil, io.EOF
	})
	if request(a, "GET", accountPath, "", nil, "").Code != 401 || request(a, "POST", accountPath, bindBook, c, "https://foreign.example").Code != 403 {
		t.Fatal("lost portal protections")
	}
	if request(a, "POST", accountPath, strings.ReplaceAll(bindBook, "backup.example", "foreign.example"), c, a.origin).Code != 409 {
		t.Fatal("caller changed origins")
	}
	status := func(mode string) {
		t.Helper()
		r := request(a, "GET", accountPath, "", c, a.origin)
		checkPrivate(t, r.Body.String())
		if r.Code != 200 || !strings.Contains(r.Body.String(), `"mode":"`+mode+`"`) || r.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("expected", mode)
		}
	}
	status("unbound")
	var logins atomic.Int32
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
		key := r.Header.Get("Remix-Userkey")
		checkBookCookies(t, r)
		if r.URL.Host != "library.example" || r.URL.RawQuery != "" {
			t.Error("unexpected credentials or origin")
			return nil, io.EOF
		}
		switch r.URL.Path {
		case "/eapi/info/domains":
			if key != "" || r.Body != nil {
				t.Error("probe must be anonymous")
			}
			return bookResponse(`{"success":1,"domains":[{"domain":"foreign.example","contentAvailable":true},{"domain":"library.example","contentAvailable":true}]}`), nil
		case "/eapi/user/login":
			if key != "" || r.FormValue("email") != "reader@example.org" || r.FormValue("password") != "fixture secret" {
				t.Error("invalid login form")
			}
			return bookResponse(fmt.Sprintf(`{"success":1,"user":{"id":123,"remix_userkey":"fixture-key-%d"}}`, logins.Add(1))), nil
		case "/eapi/user/profile":
			if r.Header.Get("Remix-Userid") != "123" || key == "" {
				t.Error("missing profile credentials")
			}
			return bookResponse(`{"success":1,"user":{"id":"123","email":"reader@example.org"}}`), nil
		case "/eapi/book/search":
			if key == "fixture-key-1" {
				res := bookResponse(`{"success":0,"error":"Invalid credentials"}`)
				res.StatusCode = 400
				return res, nil
			}
			if key != "fixture-key-2" {
				t.Error("wrong renewed session")
			}
			return bookResponse(`{"success":1,"books":[]}`), nil
		}
		return nil, io.EOF
	})
	bound := request(a, "POST", accountPath, bindBook, c, a.origin)
	checkPrivate(t, bound.Body.String())
	if bound.Code != 200 {
		t.Fatal(bound.Code)
	}
	status("auto")
	var sealed []byte
	if err := a.db.QueryRow("SELECT sealed FROM library_account").Scan(&sealed); err != nil || len(sealed) < 48 {
		t.Fatal(err)
	}
	checkPrivate(t, string(sealed))
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result := request(a, "POST", "/portal-api/books/search", sampleSearch, c, a.origin)
			if result.Code != 200 {
				t.Errorf("concurrent renewal %d", result.Code)
			}
			checkPrivate(t, result.Body.String())
		}()
	}
	wg.Wait()
	if logins.Load() != 2 {
		t.Fatal("expected a single renewal")
	}
	// The record can be reloaded with no process-local session state.
	fresh := &app{db: a.db}
	session, err := fresh.activeBookSession()
	if err != nil || session.Key != "fixture-key-2" {
		t.Fatal("session not persisted")
	}
	t.Setenv("PORTAL_ZLIBRARY_ORIGINS", "https://foreign.example")
	status("locked")
	if _, err := a.activeBookSession(); err == nil {
		t.Fatal("new destination used without consent")
	}
	t.Setenv("PORTAL_ZLIBRARY_ORIGINS", "https://library.example,https://backup.example")
	sealed[len(sealed)-1] ^= 1
	if _, err := a.db.Exec("UPDATE library_account SET sealed=?", sealed); err != nil {
		t.Fatal(err)
	}
	status("locked")
	if request(a, "DELETE", accountPath, "{}", c, a.origin).Code != 200 {
		t.Fatal("could not unlink")
	}
	status("unbound")
	if _, err := a.activeBookSession(); err == nil {
		t.Fatal("still bound")
	}
}

func TestBookAccountFailover(t *testing.T) {
	for _, mode := range []string{"offline", "reject", "mismatch", "challenge", "redirect", "unlisted", "rate-limit", "profile", "interrupted"} {
		t.Run(mode, func(t *testing.T) {
			a, c := accountApp(t)
			_, config := a.readBookAccount()
			old := zAccount{Session: zSession{Origin: config.Origins[0], ID: "123", Key: "old"}, Origins: config.Origins, Email: "reader@example.org", Password: "fixture secret"}
			if err := a.saveBookAccount(old); err != nil {
				t.Fatal(err)
			}
			logins := 0
			a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
				checkBookCookies(t, r)
				key := r.Header.Get("Remix-Userkey")
				if r.URL.Host == "library.example" && r.URL.Path == "/eapi/book/search" && key == "old" {
					if mode == "rate-limit" {
						resp := bookResponse("limited")
						resp.StatusCode = 429
						return resp, nil
					}
					return nil, io.ErrUnexpectedEOF
				}
				if r.URL.Host != "backup.example" || key == "old" {
					t.Fatal("untrusted origin or reused old token")
				}
				switch r.URL.Path {
				case "/eapi/info/domains":
					if mode == "unlisted" {
						return bookResponse(`{"success":1,"domains":[{"domain":"foreign.example","contentAvailable":true}]}`), nil
					}
					return bookResponse(`{"success":1,"domains":[{"domain":"backup.example","contentAvailable":true}]}`), nil
				case "/eapi/user/login":
					logins++
					if key != "" || r.FormValue("password") != old.Password {
						t.Fatal("bad login")
					}
					switch mode {
					case "reject":
						return bookResponse(`{"success":0,"error":"upstream-error"}`), nil
					case "challenge":
						res := bookResponse("<html>verify</html>")
						res.Header.Set("Content-Type", "text/html; charset=utf-8")
						return res, nil
					case "interrupted":
						return nil, io.ErrUnexpectedEOF
					case "redirect":
						resp := bookResponse("")
						resp.StatusCode = 307
						resp.Header.Set("Location", "https://foreign.example/")
						return resp, nil
					}
					return bookResponse(`{"success":1,"user":{"id":"123","remix_user_key":"fixture-key"}}`), nil
				case "/eapi/user/profile":
					if mode == "profile" {
						res := bookResponse(`{"success":0,"error":"Please login"}`)
						res.StatusCode = 400
						return res, nil
					}
					if mode == "mismatch" {
						return bookResponse(`{"success":1,"user":{"id":234}}`), nil
					}
					return bookResponse(`{"success":1,"user":{"id":123}}`), nil
				case "/eapi/book/search":
					if key != "fixture-key" {
						t.Fatal("missing renewed session")
					}
					return bookResponse(`{"books":[{"id":42,"hash":"aa","title":"Sample","extension":"epub"}]}`), nil
				}
				t.Fatal("unexpected request")
				return nil, io.EOF
			})
			first := true
			search := func() int {
				r := request(a, "POST", "/portal-api/books/search", sampleSearch, c, a.origin)
				checkPrivate(t, r.Body.String())
				want := map[string]string{"profile": "登录成功", "challenge": "网页或重定向", "redirect": "网页或重定向", "mismatch": "不一致", "interrupted": "登录请求中断", "reject": "未签发有效会话"}[mode]
				if first && want != "" && !strings.Contains(r.Body.String(), want) {
					t.Error("wrong login failure stage")
				}
				first = false
				return r.Code
			}
			code := search()
			_, info := a.readBookAccount()
			switch mode {
			case "offline":
				if code != 200 || info.Origin != config.Origins[1] || search() != 200 || logins != 1 {
					t.Fatal("failed to switch", code)
				}
			case "unlisted", "rate-limit":
				if code != 502 || logins != 0 || info.Mode != "auto" {
					t.Fatal("unexpected login", code)
				}
			default:
				if code != 409 || info.Mode != "paused" || search() != 409 || logins != 1 {
					t.Fatal("should not repeat login", code)
				}
			}
		})
	}
}

func TestBookLoginRejectionAndAcquisition(t *testing.T) {
	a, c := accountApp(t)
	requests := 0
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
		requests++
		switch r.URL.Path {
		case "/eapi/info/domains":
			return bookResponse(`{"success":1,"domains":[{"domain":"library.example","contentAvailable":true}]}`), nil
		case "/eapi/user/login":
			return bookResponse(`{"success":0,"error":"upstream-error"}`), nil
		}
		t.Fatal("unexpected request")
		return nil, io.EOF
	})
	for _, code := range []int{409, 429} {
		got := request(a, "POST", accountPath, bindBook, c, a.origin)
		checkPrivate(t, got.Body.String())
		if got.Code != code {
			t.Fatal(got.Code)
		}
	}
	if _, status := a.readBookAccount(); status.Mode != "unbound" || requests != 2 {
		t.Fatal("saved or retried invalid credentials")
	}
	_, config := a.readBookAccount()
	session := zSession{Origin: config.Origins[0], ID: "123", Key: "old"}
	if err := a.saveBookAccount(zAccount{Session: session, Origins: config.Origins, Email: "reader@example.org", Password: "fixture secret"}); err != nil {
		t.Fatal(err)
	}
	a.sources.results = map[string]discovery{"abc": {Key: "abc", owner: session.owner(), id: "123", hash: "a123bc", expires: time.Now().Add(time.Minute)}}
	downloads := 0
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Host + r.URL.Path {
		case "library.example/eapi/book/123/a123bc/file":
			downloads++
			return nil, io.ErrUnexpectedEOF
		case "backup.example/eapi/info/domains":
			return bookResponse(`{"success":1,"domains":[{"domain":"backup.example","contentAvailable":true}]}`), nil
		case "backup.example/eapi/user/login":
			return bookResponse(`{"success":1,"user":{"id":"123","remix_userkey":"fixture-key"}}`), nil
		case "backup.example/eapi/user/profile":
			return bookResponse(`{"success":1,"user":{"id":"123"}}`), nil
		}
		t.Fatal("unexpected retry")
		return nil, io.EOF
	})
	for range 2 {
		if code := request(a, "POST", "/portal-api/books/acquire", `{"key":"abc"}`, c, a.origin).Code; code != 409 {
			t.Fatal(code)
		}
	}
	if downloads != 1 {
		t.Fatal("replayed acquisition")
	}
}
