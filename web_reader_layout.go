package main

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"html"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	xhtml "golang.org/x/net/html"
)

// The shell contains only portal code, never the requested page. It receives
// inert markup over a private channel after the opaque sandbox is ready.
//
//go:embed web/note-web-frame.js
var readerFrameScript string

func readerFrame(w http.ResponseWriter) {
	sum := sha256.Sum256([]byte(readerFrameScript))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; script-src 'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
	io.WriteString(w, "<!doctype html><html><head><meta charset=utf-8></head><body><script>"+readerFrameScript+"</script></body></html>")
}

// Assets are returned as data in authenticated POST responses, never as an
// executable file on the portal origin. Use the same dial and redirect checks
// as for the document, with separate limits so an image cannot starve reading.
var readerAssetSlots = make(chan struct{}, 6)

func (a *app) webReaderAsset(w http.ResponseWriter, r *http.Request, u *url.URL, kind string) {
	var accept string
	switch kind {
	case "style":
		accept = "text/css"
	case "image":
		accept = "image/avif,image/webp,image/svg+xml,image/*"
	case "font":
		accept = "font/woff2,font/woff,font/ttf"
	default:
		fail(w, 400, "不支持的资源类型")
		return
	}
	select {
	case readerAssetSlots <- struct{}{}:
		defer func() { <-readerAssetSlots }()
	default:
		fail(w, 429, "网页资源加载繁忙")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, u.String(), nil)
	if err != nil {
		fail(w, 400, errReaderAddress.Error())
		return
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", "Qizhan-Reader/1.0")
	client := readerClient(a.origin)
	client.Timeout /= 2
	res, err := client.Do(req)
	if err != nil {
		fail(w, 502, "无法读取网页资源")
		return
	}
	defer res.Body.Close()
	typ, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if res.StatusCode != 200 || res.ContentLength > readerMaxBytes || !readerAssetType(kind, typ) {
		fail(w, 415, "不支持的网页资源")
		return
	}
	data, err := readPageBytes(res.Body)
	if err != nil {
		fail(w, 413, "无法读取网页资源或资源过大")
		return
	}
	if kind == "style" {
		jsonOut(w, 200, map[string]string{"url": res.Request.URL.String(), "css": string(data)})
	} else {
		jsonOut(w, 200, map[string]any{"type": typ, "data": data})
	}
}

func readerAssetType(kind, typ string) bool {
	switch typ {
	case "text/css":
		return kind == "style"
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml", "image/avif", "image/x-icon", "image/vnd.microsoft.icon":
		return kind == "image"
	case "font/woff2", "font/woff", "font/ttf", "font/otf", "application/font-woff", "application/x-font-ttf", "application/x-font-woff":
		return kind == "font"
	}
	return false
}

type readerStyle struct {
	URL   string `json:"url,omitempty"`
	CSS   string `json:"css,omitempty"`
	Media string `json:"media,omitempty"`
}
type readerLayout struct {
	Root   map[string]string `json:"root,omitempty"`
	Body   map[string]string `json:"body,omitempty"`
	Styles []readerStyle     `json:"styles,omitempty"`
	Images []string          `json:"images,omitempty"`
	Base   string            `json:"base,omitempty"`
}

var readerDataAttribute = regexp.MustCompile(`^(data-md|aria)-[a-z0-9_-]+$`)

func layoutAttribute(key string) bool {
	switch key {
	case "class", "lang", "dir", "title", "hidden", "alt", "width", "height", "align", "colspan", "rowspan", "open", "checked", "for", "role", "data-theme", "data-slot", "data-state",
		"viewbox", "d", "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "rx", "ry", "r", "points", "transform", "preserveaspectratio", "fill", "fill-rule", "clip-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity", "fill-opacity":
		return true
	}
	return readerDataAttribute.MatchString(key)
}

// Keep the printable document inert. Resources, inline styles and IDs stay
// detached until the isolated layout frame mounts. No source code or form data.
func (page *readerPage) readMarkup(raw []byte) error {
	z := xhtml.NewTokenizer(bytes.NewReader(raw))
	var body, title strings.Builder
	var skip string
	layout := new(readerLayout)
	for count := 0; count < 100000; count++ {
		typ := z.Next()
		if typ == xhtml.ErrorToken {
			if z.Err() != io.EOF {
				return z.Err()
			}
			page.Title = strings.Join(strings.Fields(title.String()), " ")
			page.HTML = body.String()
			if len(layout.Styles) > 0 || len(layout.Images) > 0 {
				page.Layout = layout
			}
			return nil
		}
		if typ == xhtml.TextToken {
			switch skip {
			case "title":
				if title.Len() < 512 {
					title.Write(z.Text())
				}
			case "style":
				layout.Styles[len(layout.Styles)-1].CSS = string(z.Text())
			case "":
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
			if typ == xhtml.EndTagToken && (tag == skip || skip == "ignored" && tag == "style") {
				skip = ""
			}
			continue
		}
		switch tag {
		case "script", "title", "iframe", "template", "textarea", "select", "object", "video", "audio", "canvas", "noscript":
			if typ == xhtml.StartTagToken {
				skip = tag
			}
			continue
		case "html", "body", "base", "link", "style", "img", "input", "button", "label", "time", "figure", "wbr", "del", "ins", "bdi", "abbr", "address", "dfn", "var", "cite", "q",
			"svg", "g", "path", "rect", "circle", "line", "polyline", "polygon", "ellipse",
			"a", "p", "div", "main", "article", "section", "header", "nav", "aside", "footer", "blockquote", "pre", "code", "kbd", "samp", "strong", "b", "i", "em", "u", "s", "small", "sup", "sub", "br", "hr", "ul", "ol", "li", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "figcaption", "details", "summary", "mark", "span":
		default:
			continue
		}
		if typ == xhtml.EndTagToken {
			switch tag {
			case "html", "body", "base", "link", "style", "img", "input":
				continue
			}
			body.WriteString("</" + tag + ">")
			continue
		}
		attrs := map[string]string{}
		for more {
			k, v, next := z.TagAttr()
			more = next
			if len(attrs) < 64 {
				attrs[string(k)] = string(v)
			}
		}
		switch tag {
		case "html", "body":
			for k := range attrs {
				if !layoutAttribute(k) {
					delete(attrs, k)
				}
			}
			if tag == "html" {
				layout.Root = attrs
			} else {
				layout.Body = attrs
			}
			continue
		case "base":
			if layout.Base == "" {
				layout.Base = attrs["href"]
			}
			continue
		case "link":
			if strings.EqualFold(attrs["rel"], "stylesheet") && attrs["href"] != "" && len(layout.Styles) < 32 {
				layout.Styles = append(layout.Styles, readerStyle{URL: attrs["href"], Media: attrs["media"]})
			}
			continue
		case "style":
			if typ == xhtml.StartTagToken {
				if len(layout.Styles) < 32 {
					layout.Styles = append(layout.Styles, readerStyle{Media: attrs["media"]})
					skip = "style"
				} else {
					skip = "ignored"
				}
			}
			continue
		case "input":
			if attrs["type"] != "checkbox" && attrs["type"] != "radio" {
				continue
			}
		}
		body.WriteString("<" + tag)
		attr := func(k, v string) { body.WriteString(" " + k + `="` + html.EscapeString(v) + `"`) }
		if tag == "img" && len(layout.Images) < 256 {
			src := attrs["src"]
			if src == "" {
				src = attrs["data-src"]
			}
			if src != "" {
				attr("data-image", strconv.Itoa(len(layout.Images)))
				layout.Images = append(layout.Images, src)
			}
		}
		for k, v := range attrs {
			switch {
			case k == "id" || tag == "a" && k == "name":
				attr("data-anchor", v)
			case k == "style":
				attr("data-inline", v)
			case tag == "a" && k == "href" && len(v) <= 4096:
				attr("href", v)
			case tag == "input" && k == "type":
				attr("type", v)
			case tag == "input" && k == "name":
				attr("data-group", v)
			case layoutAttribute(k):
				attr(k, v)
			}
		}
		if typ == xhtml.SelfClosingTagToken {
			body.WriteString(" /")
		}
		body.WriteByte('>')
	}
	return errReaderLarge
}
