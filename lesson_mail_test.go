package main

import (
	"strings"
	"testing"
)

func TestLessonMailDurableRetryAndClaimOwnership(t *testing.T) {
	a, _, _ := listeningApp(t)
	a.listening.mailEnabled = true
	id := strings.Repeat("a", 64)
	if _, err := a.db.Exec("INSERT INTO lessons(id,path,title,state,created) VALUES(?,?,?,'voicing',1)", id, "vllm-learning/tensor.md", "张量 · 第一章"); err != nil {
		t.Fatal(err)
	}
	if job, err := claimLessonMail(a.db, 100); err != nil || job != nil {
		t.Fatal("unfinished lesson notified", job, err)
	}
	if err := a.completeLesson(id, 100); err != nil {
		t.Fatal(err)
	}
	first, err := claimLessonMail(a.db, 100)
	if err != nil || first == nil || first.Lesson != id || first.Title != "张量 · 第一章" {
		t.Fatal(first, err)
	}
	if job, err := claimLessonMail(a.db, 101); err != nil || job != nil {
		t.Fatal("duplicate claim", job, err)
	}
	if err := finishLessonMail(a.db, first.Event, strings.Repeat("b", 64), true, 101); err == nil {
		t.Fatal("forged receipt accepted")
	}
	// A crashed sender's lease can be recovered. Its stale acknowledgement cannot
	// mark the replacement worker's claim as sent.
	second, err := claimLessonMail(a.db, 221)
	if err != nil || second == nil || second.Event != first.Event || second.Claim == first.Claim {
		t.Fatal(second, err)
	}
	if err := finishLessonMail(a.db, first.Event, first.Claim, true, 222); err == nil {
		t.Fatal("stale receipt accepted")
	}
	if err := finishLessonMail(a.db, second.Event, second.Claim, false, 222); err != nil {
		t.Fatal(err)
	}
	if job, err := claimLessonMail(a.db, 223); err != nil || job != nil {
		t.Fatal("retry backoff missing", job, err)
	}
	third, err := claimLessonMail(a.db, 400)
	if err != nil || third == nil || third.Event != first.Event {
		t.Fatal(third, err)
	}
	if err := finishLessonMail(a.db, third.Event, third.Claim, true, 401); err != nil {
		t.Fatal(err)
	}
	if job, err := claimLessonMail(a.db, 10000); err != nil || job != nil {
		t.Fatal("sent job repeated", job, err)
	}
	// A new successful generation has a new message identity.
	if err := a.completeLesson(id, 10001); err != nil {
		t.Fatal(err)
	}
	fourth, err := claimLessonMail(a.db, 10002)
	if err != nil || fourth == nil || fourth.Event == first.Event {
		t.Fatal(fourth, err)
	}
	if _, err := a.db.Exec("DELETE FROM lessons WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	if job, err := claimLessonMail(a.db, 11000); err != nil || job != nil {
		t.Fatal("deleted lesson notified", job, err)
	}
}

func TestLessonMailOptInAndAtomicCompletion(t *testing.T) {
	a, _, _ := listeningApp(t)
	id := strings.Repeat("c", 64)
	if _, err := a.db.Exec("INSERT INTO lessons(id,path,title,state,created) VALUES(?, 'a.md', 'title', 'voicing', 1)", id); err != nil {
		t.Fatal(err)
	}
	if err := a.completeLesson(id, 100); err != nil {
		t.Fatal(err)
	}
	if job, err := claimLessonMail(a.db, 101); err != nil || job != nil {
		t.Fatal("disabled mail sent", job, err)
	}
	a.listening.mailEnabled = true
	if _, err := a.db.Exec("UPDATE lessons SET state='voicing'; DROP TABLE lesson_mail"); err != nil {
		t.Fatal(err)
	}
	if err := a.completeLesson(id, 102); err == nil {
		t.Fatal("missing outbox ignored")
	}
	lesson, err := a.getLesson(id)
	if err != nil || lesson.State != "voicing" {
		t.Fatal("completion not atomic", lesson.State, err)
	}
}
