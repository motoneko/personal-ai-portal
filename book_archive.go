package main

import (
	"archive/zip"
	"bytes"
	"cmp"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/net/html"
)

// Read individual archive entries by index without ever extracting filenames.
func bookEntry(f *zip.File, limit int64) ([]byte, error) {
	if f.UncompressedSize64 > uint64(limit) || f.Flags&1 != 0 {
		return nil, errors.New("entry too large or encrypted")
	}
	r, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("entry too large")
	}
	return data, err
}
func zipPaths(z *zip.ReadCloser) map[string]int {
	m := map[string]int{}
	for i, f := range z.File {
		m[f.Name] = i
	}
	return m
}
func epubPath(base, href string) string {
	u, err := url.Parse(href)
	if err != nil || u.Host != "" || u.IsAbs() || u.Path == "" {
		return ""
	}
	if strings.HasPrefix(u.Path, "/") {
		return strings.TrimPrefix(path.Clean(u.Path), "/")
	}
	return path.Join(path.Dir(base), u.Path)
}
func bookImage(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".webp", ".jpeg", ".jpg", ".gif":
		return true
	}
	return false
}

var bookDigits = regexp.MustCompile(`[0-9]+`)

func orderName(s string) string {
	return bookDigits.ReplaceAllStringFunc(strings.ToLower(s), func(digits string) string {
		if len(digits) >= 14 {
			return digits
		}
		return strings.Repeat("0", 14-len(digits)) + digits
	})
}

func inspectBookArchive(name string, b *libraryBook) ([]int, error) {
	z, err := zip.OpenReader(name)
	if err != nil {
		return nil, err
	}
	defer z.Close()
	invalid := errors.New("invalid ebook")
	if len(z.File) > 6000 {
		return nil, invalid
	}
	var pages []int
	if b.Kind == "cbz" {
		keys := map[int]string{}
		for i, f := range z.File {
			if bookImage(f.Name) && !strings.HasPrefix(f.Name, "__MACOSX/") && !strings.HasPrefix(path.Base(f.Name), ".") {
				if f.UncompressedSize64 > 16<<20 || f.Flags&1 != 0 {
					return nil, invalid
				}
				pages = append(pages, i)
				keys[i] = orderName(f.Name)
			}
		}
		if len(pages) == 0 {
			return nil, invalid
		}
		slices.SortStableFunc(pages, func(i, j int) int { return cmp.Compare(keys[i], keys[j]) })
		b.Cover = pages[0]
		return pages, nil
	}
	paths := zipPaths(z)
	readXML := func(p string, dest any) error {
		i, ok := paths[p]
		if !ok {
			return invalid
		}
		data, e := bookEntry(z.File[i], 1<<20)
		if e != nil {
			return e
		}
		return xml.Unmarshal(data, dest)
	}
	var container struct {
		Roots []struct {
			Path string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	if readXML("META-INF/container.xml", &container) != nil || len(container.Roots) == 0 {
		return nil, invalid
	}
	base := container.Roots[0].Path
	var opf struct {
		Title  string `xml:"metadata>title"`
		Author string `xml:"metadata>creator"`
		Meta   []struct {
			Name    string `xml:"name,attr"`
			Content string `xml:"content,attr"`
		} `xml:"metadata>meta"`
		Items []struct {
			ID    string `xml:"id,attr"`
			Href  string `xml:"href,attr"`
			Props string `xml:"properties,attr"`
		} `xml:"manifest>item"`
		Spine []struct {
			ID string `xml:"idref,attr"`
		} `xml:"spine>itemref"`
	}
	if readXML(base, &opf) != nil {
		return nil, invalid
	}
	if t := bookText(opf.Title, 120); t != "" {
		b.Title = t
	}
	b.Author = bookText(opf.Author, 60)
	cover := ""
	for _, m := range opf.Meta {
		if m.Name == "cover" {
			cover = m.Content
		}
	}
	entries := map[string]int{}
	for _, m := range opf.Items {
		name := epubPath(base, m.Href)
		if i, ok := paths[name]; ok && m.ID != "" {
			entries[m.ID] = i
			if (m.ID == cover || slices.Contains(strings.Fields(m.Props), "cover-image")) && bookImage(name) {
				b.Cover = i
			}
		}
	}
	for _, ref := range opf.Spine {
		i, ok := entries[ref.ID]
		if !ok || z.File[i].UncompressedSize64 > 3<<20 || z.File[i].Flags&1 != 0 {
			return nil, invalid
		}
		pages = append(pages, i)
	}
	if len(pages) == 0 || len(pages) > 3000 {
		return nil, invalid
	}
	return pages, nil
}

// Reconstruct text with a small set of structural tags. No book-supplied
// links, styles, event handlers, embeds or external requests survive.
func chapterMarkup(data []byte, z *zip.ReadCloser, base, id string) (string, error) {
	paths := zipPaths(z)
	var out strings.Builder
	parser := html.NewTokenizer(bytes.NewReader(data))
	for out.Len() < 6<<20 {
		kind := parser.Next()
		if kind == html.ErrorToken {
			if parser.Err() != io.EOF {
				return "", parser.Err()
			}
			return out.String(), nil
		}
		t := parser.Token()
		if kind == html.TextToken {
			out.WriteString(html.EscapeString(t.Data))
			continue
		}
		if kind != html.StartTagToken && kind != html.EndTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		switch t.Data {
		case "title", "style", "script", "iframe", "noscript":
			if kind == html.StartTagToken {
				for {
					k := parser.Next()
					if k == html.ErrorToken || k == html.EndTagToken {
						break
					}
				}
			}
		case "img", "image":
			for _, a := range t.Attr {
				if a.Key != "src" && a.Key != "href" && a.Key != "xlink:href" {
					continue
				}
				p := epubPath(base, a.Val)
				if i, ok := paths[p]; ok && bookImage(p) {
					fmt.Fprintf(&out, `<img src="/portal-api/books/%s/pic/%d" loading="lazy" alt="">`, id, i)
					break
				}
			}
		case "p", "div", "section", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "tr", "th", "td", "em", "strong", "i", "b", "pre", "code", "blockquote", "hr", "sub", "sup", "ruby", "rt":
			out.WriteString("<")
			if kind == html.EndTagToken {
				out.WriteString("/")
			}
			out.WriteString(t.Data + ">")
		}
	}
	return "", errors.New("chapter too large")
}
func serveBookPart(w http.ResponseWriter, id, file, kind, spine, operation string, n int) {
	z, err := zip.OpenReader(file)
	if err != nil {
		fail(w, 422, "无法读取电子书")
		return
	}
	defer z.Close()
	if operation == "page" {
		var entries []int
		if json.Unmarshal([]byte(spine), &entries) != nil || n < 1 || n > len(entries) {
			fail(w, 404, "没有这一页")
			return
		}
		n = entries[n-1]
	}
	if n < 0 || n >= len(z.File) {
		fail(w, 404, "资源不存在")
		return
	}
	f := z.File[n]
	if operation == "page" && kind == "epub" {
		data, err := bookEntry(f, 3<<20)
		if err == nil {
			if markup, e := chapterMarkup(data, z, f.Name, id); e == nil {
				jsonOut(w, 200, map[string]string{"html": markup})
				return
			}
		}
		fail(w, 422, "无法显示这一章")
		return
	}
	if bookImage(f.Name) {
		if data, err := bookEntry(f, 16<<20); err == nil {
			typ := http.DetectContentType(data)
			if typ == "image/jpeg" || typ == "image/png" || typ == "image/webp" || typ == "image/gif" {
				w.Header().Set("Content-Type", typ)
				w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
				w.Write(data)
				return
			}
		}
	}
	fail(w, 422, "无法显示这张图片")
}
