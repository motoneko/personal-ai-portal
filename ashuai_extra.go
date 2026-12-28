package main

import (
	"cmp"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

const extraOrigin = "https://www.yiningguanggao.com/99comic/art133657/"

var (
	extraLink  = regexp.MustCompile(`^cha([1-9][0-9]{0,11})\.html$`)
	extraName  = regexp.MustCompile(`^第?([0-9]{1,4})(册|期|话)(（[1-9]）| [\p{Han}0-9]{1,24})?$`)
	extraImage = regexp.MustCompile(`^https://img\.testrainshine\.top/prod/74/74291/([0-9]+)/([0-9]+)_[a-f0-9]+\.jpg$`)
)

func comicClass(n *html.Node, name string) bool {
	return slices.Contains(strings.Fields(comicAttr(n, "class")), name)
}

func extraIndex(doc *html.Node) []comicChapter {
	var list []comicChapter
	seen := map[string]bool{}
	for el := range doc.Descendants() {
		if el.Data != "ul" || !comicClass(el, "chapter-list") {
			continue
		}
		for a := range el.Descendants() {
			if a.Data != "a" || a.LastChild == nil || a.LastChild.Type != html.TextNode {
				continue
			}
			href := extraLink.FindStringSubmatch(comicAttr(a, "href"))
			name := extraName.FindStringSubmatch(strings.TrimSpace(a.LastChild.Data))
			if href == nil || name == nil {
				continue
			}
			num, _ := strconv.Atoi(name[1])
			// The existing editions already cover these numbers.
			if name[2] == "册" && num <= 30 || name[2] != "册" && num <= 167 {
				continue
			}
			title := "第" + name[1] + name[2] + name[3]
			id := "n" + href[1] // keep existing IDs and progress independent
			if seen[id] || seen[title] {
				continue
			}
			seen[id], seen[title] = true, true
			list = append(list, comicChapter{id, title})
		}
	}
	// The host interleaves books and issues. Its IDs are not chronological.
	number := func(c comicChapter) int {
		n, _ := strconv.Atoi(extraName.FindStringSubmatch(c.Title)[1])
		return n
	}
	slices.SortFunc(list, func(a, b comicChapter) int {
		if diff := cmp.Compare(number(a), number(b)); diff != 0 {
			return diff
		}
		return strings.Compare(a.Title, b.Title)
	})
	return list
}

func extraEditions(list []comicChapter) map[string][]comicChapter {
	books := map[string][]comicChapter{"volumes": {}, "issues": {}}
	for _, c := range list {
		key := "issues"
		if strings.HasSuffix(c.Title, "册") {
			key = "volumes"
		}
		books[key] = append(books[key], c)
	}
	return books
}

func extraPages(doc *html.Node, title string) []string {
	var pages []string
	var folder string
	var matchesTitle bool
	for n := range doc.Descendants() {
		if n.Data == "span" && comicClass(n, "chapter-ii") && n.FirstChild != nil && n.FirstChild.Type == html.TextNode {
			name := strings.TrimSpace(n.FirstChild.Data)
			if "第"+strings.TrimPrefix(name, "第") == title {
				matchesTitle = true
			}
		}
		if n.Data != "div" || !comicClass(n, "chapter-content") {
			continue
		}
		for img := range n.Descendants() {
			if img.Data != "img" || !comicClass(img, "lazy-img") {
				continue
			}
			src := comicAttr(img, "data-original")
			m := extraImage.FindStringSubmatch(src)
			if m == nil || len(pages) >= 300 || m[2] != strconv.Itoa(len(pages)+1) || folder != "" && folder != m[1] {
				return nil
			}
			folder = m[1]
			pages = append(pages, src)
		}
	}
	if !matchesTitle || len(pages) < 2 {
		return nil
	}
	return pages
}
