package main

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"
)

// Keep a snapshot of the approved edition. A later search must not silently
// replace a queued item. Never replay downloads after a restart or a timeout.
type bookJob struct {
	Book    discovery `json:"book"`
	State   string    `json:"state"`
	Message string    `json:"message,omitempty"`
	Refresh bool      `json:"refresh,omitempty"`
}

func (j *bookJob) active() bool { return j.State == "waiting" || j.State == "running" }

func (a *app) acquireBook(ctx context.Context, b discovery) (libraryBook, *bookFailure) {
	s := &a.sources
	if time.Now().After(b.expires) {
		return libraryBook{}, &bookFailure{404, "书目已过期，请刷新后确认版本"}
	}
	if !s.adding.TryLock() {
		return libraryBook{}, &bookFailure{409, "已有书籍正在添加，请稍后重试"}
	}
	defer s.adding.Unlock()
	var exists bool
	if err := a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM library_books WHERE id=?)", b.Key).Scan(&exists); err != nil {
		return libraryBook{}, &bookFailure{500, "无法读取已有藏书"}
	}
	if exists {
		return libraryBook{}, &bookFailure{409, "此书已在书架或归档中"}
	}
	session, err := a.activeBookSession()
	if err != nil {
		return libraryBook{}, &bookFailure{409, "请先确认书源授权，再重新添加"}
	}
	if session.owner() != b.owner {
		return libraryBook{}, &bookFailure{409, "书源已切换，请重新搜索"}
	}
	res, e := s.download(ctx, session, b)
	if errors.Is(e, errZExpired) || errors.Is(e, errZUnavailable) {
		if _, err = a.renewBookSession(ctx, session, e); err != nil {
			return libraryBook{}, &bookFailure{409, "书源不可用，请检查账号后重试"}
		}
		return libraryBook{}, &bookFailure{409, "书源已重新连接，请刷新后确认版本"}
	}
	if e != nil {
		return libraryBook{}, &bookFailure{502, "没有取得可添加的同源文件，请查看来源站或导入已有文件"}
	}
	defer res.Body.Close()
	return a.saveBook(res.Body, res.ContentLength, libraryBook{ID: b.Key, Title: bookText(b.Title, 120), Author: bookText(b.Author, 60), Kind: b.Format, Shelf: "电子书", Page: 1, Cover: -1, Added: time.Now().UnixMilli()}, false)
}

func (a *app) runBookQueue() {
	s := &a.sources
	for {
		s.mu.Lock()
		i := slices.IndexFunc(s.queue, func(j *bookJob) bool { return j.State == "waiting" })
		if i < 0 {
			s.running = false
			s.mu.Unlock()
			return
		}
		job := s.queue[i]
		job.State = "running"
		s.mu.Unlock()

		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		_, problem := a.acquireBook(ctx, job.Book)
		cancel()
		s.mu.Lock()
		job.State = "done"
		if problem != nil {
			job.State = "failed"
			job.Message = problem.message
			job.Refresh = problem.status == 404 || problem.status == 409
		}
		s.mu.Unlock()
	}
}

func (a *app) bookQueue(w http.ResponseWriter, r *http.Request) {
	s := &a.sources
	switch r.Method {
	case http.MethodGet:
	case http.MethodPost:
		var in struct {
			Items  []struct{ Key, Version string }
			Cancel string
			Clear  bool
		}
		if !decode(w, r, &in) {
			return
		}
		if len(in.Items) > 25 || len(in.Items) == 0 && in.Cancel == "" && !in.Clear {
			fail(w, 400, "每次请选择 1 至 25 个版本")
			return
		}
		s.auth.Lock()
		defer s.auth.Unlock()
		s.mu.Lock()
		if in.Clear || in.Cancel != "" {
			s.queue = slices.DeleteFunc(s.queue, func(j *bookJob) bool {
				return in.Clear && !j.active() || j.State == "waiting" && j.Book.Key == in.Cancel
			})
		} else {
			session, err := a.activeBookSession()
			if err != nil {
				s.mu.Unlock()
				bookAccountError(w, err)
				return
			}
			var batch []*bookJob
			active := map[string]bool{}
			for _, j := range s.queue {
				if j.active() {
					active[j.Book.Key] = true
				}
			}
			for _, item := range in.Items {
				if active[item.Key] {
					continue
				}
				b, ok := s.results[item.Key]
				if !ok || session.owner() != b.owner || item.Version == "" || b.Version != item.Version || time.Now().After(b.expires) {
					s.mu.Unlock()
					fail(w, 409, "书目已过期或版本变更，请刷新后确认")
					return
				}
				batch = append(batch, &bookJob{Book: b, State: "waiting"})
				active[b.Key] = true
			}
			if len(active) > 50 {
				s.mu.Unlock()
				fail(w, 409, "队列已有较多任务，请稍后继续添加")
				return
			}
			s.queue = slices.DeleteFunc(s.queue, func(j *bookJob) bool { return !j.active() && active[j.Book.Key] })
			s.queue = append(s.queue, batch...)
			for len(s.queue) > 75 {
				i := slices.IndexFunc(s.queue, func(j *bookJob) bool { return !j.active() })
				s.queue = slices.Delete(s.queue, i, i+1)
			}
			if !s.running && len(batch) > 0 {
				s.running = true
				go a.runBookQueue()
			}
		}
		s.mu.Unlock()
	default:
		fail(w, 405, "操作不支持")
		return
	}
	s.mu.Lock()
	snapshot := make([]bookJob, len(s.queue))
	for i, j := range s.queue {
		snapshot[i] = *j
	}
	s.mu.Unlock()
	jsonOut(w, 200, snapshot)
}

func (a *app) rememberBookSearch(q string) {
	_, _ = a.db.Exec(`INSERT OR REPLACE INTO library_searches(term) VALUES(?);
 DELETE FROM library_searches WHERE id NOT IN (SELECT id FROM library_searches ORDER BY id DESC LIMIT 12)`, q)
}

func (a *app) bookHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		var in struct {
			Term string
			All  bool
		}
		if !decode(w, r, &in) {
			return
		}
		if _, err := a.db.Exec("DELETE FROM library_searches WHERE term=? OR ?", in.Term, in.All); err != nil {
			fail(w, 500, "清除失败")
			return
		}
	} else if r.Method != http.MethodGet {
		fail(w, 405, "操作不支持")
		return
	}
	rows, e := a.db.Query("SELECT term FROM library_searches ORDER BY id DESC LIMIT 12")
	if e != nil {
		fail(w, 500, "无法读取搜索历史")
		return
	}
	defer rows.Close()
	terms := []string{}
	for rows.Next() {
		var term string
		if rows.Scan(&term) != nil {
			fail(w, 500, "无法读取搜索历史")
			return
		}
		terms = append(terms, term)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取搜索历史")
		return
	}
	jsonOut(w, 200, terms)
}
