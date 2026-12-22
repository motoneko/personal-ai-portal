package main

import (
	"bytes"
	"context"
	"errors"
	"html"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const readerMaxBytes = 2 << 20

var readerSlots = make(chan struct{}, 2)
var errReaderAddress = errors.New("只支持使用标准端口的公开 HTTP 或 HTTPS 网页")
var errReaderLarge = errors.New("页面过大，请在原网站查看")
var errReaderUnsupported = errors.New("未能读取网页正文，请在原网站查看")

// Global unicast alone includes networks reserved for special use.
var readerExcluded = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

func readerPublic(ip netip.Addr) bool {
	ip = ip.Unmap()
	if ip.Zone() != "" || !ip.IsGlobalUnicast() || ip.IsPrivate() || (ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip)) {
		return false
	}
	for _, block := range readerExcluded {
		if block.Contains(ip) {
			return false
		}
	}
	return true
}

func readerAllowed(u *url.URL, origin string) bool {
	if u == nil || u.User != nil || u.Opaque != "" || len(u.String()) > 4096 {
		return false
	}
	port := u.Port()
	if !(u.Scheme == "https" && (port == "" || port == "443") || u.Scheme == "http" && (port == "" || port == "80")) {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	own, _ := url.Parse(origin)
	if host == "" || own != nil && strings.EqualFold(host, own.Hostname()) || strings.ContainsAny(host, "%\\") {
		return false
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		return readerPublic(ip)
	}
	return strings.Contains(host, ".") && !strings.HasSuffix(host, ".localhost") && !strings.HasSuffix(host, ".local") && !strings.HasSuffix(host, ".internal")
}

// Check the actual resolved endpoint for every socket before connecting.
// The transport uses no environment proxy, cookie jar, or portal credentials.
func readerSocket(_ context.Context, _, address string, _ syscall.RawConn) error {
	endpoint, err := netip.ParseAddrPort(address)
	if err != nil || (endpoint.Port() != 80 && endpoint.Port() != 443) || !readerPublic(endpoint.Addr()) {
		return errReaderAddress
	}
	return nil
}

func readerClient(origin string) *http.Client {
	dialer := net.Dialer{Timeout: 5 * time.Second, ControlContext: readerSocket}
	return &http.Client{
		Timeout:   14 * time.Second,
		Transport: &http.Transport{DialContext: dialer.DialContext, DisableKeepAlives: true, TLSHandshakeTimeout: 5 * time.Second, MaxResponseHeaderBytes: 64 << 10},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > 4 || !readerAllowed(req.URL, origin) || (via[len(via)-1].URL.Scheme == "https" && req.URL.Scheme != "https") {
				return errReaderAddress
			}
			req.Header.Del("Referer")
			return nil
		},
	}
}

type readerPage struct {
	URL   string `json:"url"`
	Title string `json:"title"`
	HTML  string `json:"html"`
}

func (a *app) webReader(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		fail(w, 405, "不支持的请求")
		return
	}
	var in struct {
		URL string `json:"url"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if !decode(w, r, &in) {
		return
	}
	u, err := url.Parse(in.URL)
	if err != nil || !readerAllowed(u, a.origin) {
		fail(w, 400, errReaderAddress.Error())
		return
	}
	select {
	case readerSlots <- struct{}{}:
		defer func() { <-readerSlots }()
	default:
		fail(w, 429, "已有多个网页正在加载，请稍后重试")
		return
	}
	page, err := fetchReaderPage(r.Context(), readerClient(a.origin), u)
	if err != nil {
		switch {
		case errors.Is(err, errReaderAddress):
			fail(w, 400, errReaderAddress.Error())
		case errors.Is(err, errReaderLarge):
			fail(w, 413, errReaderLarge.Error())
		default:
			fail(w, 502, errReaderUnsupported.Error())
		}
		return
	}
	jsonOut(w, 200, page)
}

func fetchReaderPage(ctx context.Context, client *http.Client, u *url.URL) (readerPage, error) {
	var page readerPage
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return page, errReaderAddress
	}
	req.Header.Set("Accept", "text/html, application/xhtml+xml, text/plain")
	req.Header.Set("User-Agent", "Qizhan-Reader/1.0")
	res, err := client.Do(req)
	if err != nil {
		return page, err
	}
	defer res.Body.Close()
	ct := res.Header.Get("Content-Type")
	kind, params, _ := mime.ParseMediaType(ct)
	if res.StatusCode != 200 || (kind != "text/html" && kind != "application/xhtml+xml" && kind != "text/plain") {
		return page, errReaderUnsupported
	}
	if res.ContentLength > readerMaxBytes {
		return page, errReaderLarge
	}
	data, err := readPageBytes(res.Body)
	if err != nil {
		return page, err
	}
	if params["charset"] != "" || !utf8.Valid(data) {
		decoded, err := charset.NewReader(bytes.NewReader(data), ct)
		if err != nil {
			return page, err
		}
		data, err = readPageBytes(decoded)
		if err != nil {
			return page, err
		}
	}
	page.URL = res.Request.URL.String()
	if kind == "text/plain" {
		page.HTML = "<pre>" + html.EscapeString(string(data)) + "</pre>"
	} else {
		page.Title, page.HTML, err = readerMarkup(data)
	}
	return page, err
}

func readPageBytes(r io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, readerMaxBytes+1))
	if len(b) > readerMaxBytes {
		return nil, errReaderLarge
	}
	return b, err
}

// Rebuild inert, text-only formatting. Never forward the source document,
// its styles, forms, media URLs or executable elements to the browser.
func readerMarkup(raw []byte) (string, string, error) {
	z := xhtml.NewTokenizer(bytes.NewReader(raw))
	var body, title strings.Builder
	var skip string
	for count := 0; count < 100000; count++ {
		typ := z.Next()
		if typ == xhtml.ErrorToken {
			if z.Err() != io.EOF {
				return "", "", z.Err()
			}
			return strings.Join(strings.Fields(title.String()), " "), body.String(), nil
		}
		if typ == xhtml.TextToken {
			if skip == "title" && title.Len() < 512 {
				title.Write(z.Text())
			} else if skip == "" {
				body.WriteString(html.EscapeString(string(z.Text())))
			}
			continue
		}
		if typ != xhtml.StartTagToken && typ != xhtml.EndTagToken && typ != xhtml.SelfClosingTagToken {
			continue
		}
		name, more := z.TagName()
		tag := string(name)
		if skip != "" {
			if typ == xhtml.EndTagToken && tag == skip {
				skip = ""
			}
			continue
		}
		switch tag {
		case "script", "style", "svg", "math", "title", "iframe", "template", "button", "textarea", "select", "object", "video", "audio", "canvas":
			if typ == xhtml.StartTagToken {
				skip = tag
			}
			continue
		case "a", "p", "div", "main", "article", "section", "header", "nav", "aside", "footer", "blockquote", "pre", "code", "kbd", "samp", "strong", "b", "i", "em", "u", "s", "small", "sup", "sub", "br", "hr", "ul", "ol", "li", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "figcaption", "details", "summary", "mark", "span":
		default:
			continue
		}
		if typ == xhtml.EndTagToken {
			body.WriteString("</" + tag + ">")
			continue
		}
		body.WriteString("<" + tag)
		for more {
			key, val, next := z.TagAttr()
			more = next
			if string(key) == "id" || (tag == "a" && string(key) == "name") {
				body.WriteString(` data-anchor="` + html.EscapeString(string(val)) + `"`)
			} else if tag == "a" && string(key) == "href" && len(val) <= 4096 {
				body.WriteString(` href="` + html.EscapeString(string(val)) + `"`)
			}
		}
		body.WriteByte('>')
	}
	return "", "", errReaderLarge
}
