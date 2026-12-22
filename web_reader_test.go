package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestWebReaderBoundary(t *testing.T) {
	a := testApp(t)
	route := "/portal-api/web-reader"
	if request(a, "POST", route, "{}", nil, a.origin).Code != 401 {
		t.Fatal("public page fetch")
	}
	cookie := loginCookie(t, a)
	if request(a, "POST", route, "{}", cookie, "https://other.test").Code != 403 {
		t.Fatal("cross-origin request")
	}
	if request(a, "GET", route, "", cookie, a.origin).Code != 405 {
		t.Fatal("URL query should not trigger reader")
	}
	for _, target := range []string{"https://portal.test/", "file:///tmp/invalid", "http://localhost/", "https://user@public.example", "https://example.com:8443/", "http://169.254.169.254/", "http://127.0.0.1/", "http://[::ffff:127.0.0.1]/"} {
		if res := request(a, "POST", route, `{"url":"`+target+`"}`, cookie, a.origin); res.Code != 400 {
			t.Fatalf("unexpected response %s %d", target, res.Code)
		}
	}
	for _, ip := range []string{"192.168.1.1:80", "10.0.1.2:443", "169.254.169.254:80", "100.64.0.1:80", "[::1]:443", "[fd00::1]:80", "[::ffff:10.0.0.1]:443", "[64:ff9b::a00:1]:443", "[2001:db8::1]:80", "[fe80::1%eth0]:80", "8.8.8.8:22"} {
		if readerSocket(context.Background(), "tcp", ip, nil) == nil {
			t.Errorf("invalid reader endpoint %q", ip)
		}
	}
	for _, ip := range []string{"8.8.8.8:80", "[2606:4700:4700::1111]:443"} {
		if readerSocket(context.Background(), "tcp", ip, nil) != nil {
			t.Errorf("valid reader endpoint %q", ip)
		}
	}
}

type readerRoundTrip func(*http.Request) (*http.Response, error)

func (rt readerRoundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return rt(req) }
func TestWebReaderDocuments(t *testing.T) {
	u, _ := url.Parse("https://example.com/start")
	client := readerClient("https://portal.test")
	redirect := "/article"
	kind := "text/html; charset=utf-8"
	source := `<html><head><title>Hello &amp; welcome</title><style>unsafe</style></head><body onload="unsafe"><main><h1 id="t">标题</h1><script>unsafe</script><iframe src="unsafe"></iframe><img src="unsafe"><a href="../about?a=1&amp;b=2" onclick="unsafe">more</a><p>Translate &lt;this&gt;.</p></main></body></html>`
	client.Transport = readerRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.Header.Get("Cookie")+r.Header.Get("Authorization")+r.Header.Get("Referer") != "" {
			t.Fatal("forwarded private request headers")
		}
		if r.URL.Path == "/start" {
			return &http.Response{Request: r, StatusCode: 302, Header: http.Header{"Location": {redirect}, "Set-Cookie": {"a=1"}}, Body: http.NoBody}, nil
		}
		if r.URL.String() != "https://example.com/article" {
			t.Fatal("did not validate redirect")
		}
		return &http.Response{Request: r, StatusCode: 200, Header: http.Header{"Content-Type": {kind}}, Body: io.NopCloser(strings.NewReader(source))}, nil
	})
	page, err := fetchReaderPage(context.Background(), client, u)
	if err != nil || page.URL != "https://example.com/article" || page.Title != "Hello & welcome" || strings.Contains(page.HTML, "unsafe") || !strings.Contains(page.HTML, `<h1 data-anchor="t">标题</h1>`) || !strings.Contains(page.HTML, "Translate &lt;this&gt;.") || !strings.Contains(page.HTML, `href="../about?a=1&amp;b=2"`) {
		t.Fatalf("%+v %v", page, err)
	}
	kind = "text/plain"
	page, err = fetchReaderPage(context.Background(), client, u)
	if err != nil || !strings.HasPrefix(page.HTML, "<pre>&lt;html&gt;") {
		t.Fatal("plain text markup was interpreted")
	}
	kind = "application/pdf"
	if _, err = fetchReaderPage(context.Background(), client, u); !errors.Is(err, errReaderUnsupported) {
		t.Fatal(err)
	}
	kind = "text/html"
	source = strings.Repeat("a", readerMaxBytes+1)
	if _, err = fetchReaderPage(context.Background(), client, u); !errors.Is(err, errReaderLarge) {
		t.Fatal(err)
	}
	for _, redirect = range []string{"http://example.com/article", "https://127.0.0.1/", "https://portal.test/home", "https://user@example.com/"} {
		if _, err = fetchReaderPage(context.Background(), client, u); !errors.Is(err, errReaderAddress) {
			t.Fatalf("redirect %s %v", redirect, err)
		}
	}
}
