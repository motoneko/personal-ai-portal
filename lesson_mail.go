package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"
)

const lessonMailSchema = `CREATE TABLE IF NOT EXISTS lesson_mail (
 lesson_id TEXT PRIMARY KEY, event_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL, claim TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt INTEGER NOT NULL, created INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0
);`

type lessonMail struct {
	Event  string `json:"event"`
	Claim  string `json:"claim"`
	Lesson string `json:"lesson"`
	Title  string `json:"title"`
	Path   string `json:"path"`
}

// The ready state and notification are committed together. Existing ready lessons
// are never backfilled, and reading a cached lesson cannot enqueue another email.
func (a *app) completeLesson(id string, now int64) error {
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE lessons SET state='ready',error='' WHERE id=?", id); err != nil {
		return err
	}
	if a.listening.mailEnabled {
		_, err = tx.Exec(`INSERT INTO lesson_mail(lesson_id,event_id,state,next_attempt,created) VALUES(?,?,'pending',?,?)
 ON CONFLICT(lesson_id) DO UPDATE SET event_id=excluded.event_id,state='pending',claim='',attempts=0,next_attempt=excluded.next_attempt,created=excluded.created,sent=0`, id, token(), now, now)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func claimLessonMail(db *sql.DB, now int64) (*lessonMail, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM lesson_mail WHERE lesson_id NOT IN (SELECT id FROM lessons)"); err != nil {
		return nil, err
	}
	var job lessonMail
	err = tx.QueryRow(`SELECT m.event_id,m.lesson_id,l.title,l.path FROM lesson_mail m JOIN lessons l ON l.id=m.lesson_id
 WHERE m.state IN ('pending','sending') AND m.next_attempt<=? AND l.state='ready' ORDER BY m.created,m.event_id LIMIT 1`, now).Scan(&job.Event, &job.Lesson, &job.Title, &job.Path)
	if err == sql.ErrNoRows {
		return nil, tx.Commit()
	}
	if err != nil {
		return nil, err
	}
	job.Claim = token()
	if _, err = tx.Exec("UPDATE lesson_mail SET state='sending',claim=?,attempts=min(attempts+1,64),next_attempt=? WHERE event_id=?", job.Claim, now+120, job.Event); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return &job, nil
}

func finishLessonMail(db *sql.DB, event, claim string, sent bool, now int64) error {
	if !validLessonID(event) || !validLessonID(claim) {
		return errors.New("invalid notification receipt")
	}
	var result sql.Result
	var err error
	if sent {
		result, err = db.Exec("UPDATE lesson_mail SET state='sent',claim='',sent=? WHERE event_id=? AND claim=? AND state='sending'", now, event, claim)
	} else {
		result, err = db.Exec("UPDATE lesson_mail SET state='pending',claim='',next_attempt=?+min(3600,30*(1 << min(attempts,7))) WHERE event_id=? AND claim=? AND state='sending'", now, event, claim)
	}
	if err != nil {
		return err
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if rows != 1 {
		return errors.New("notification claim is no longer current")
	}
	return nil
}

// Host-only transport: SMTP credentials stay in the existing root-private mail
// service, never in the web container or browser. Output must be captured privately.
func lessonMailCommand() bool {
	if len(os.Args) < 2 {
		return false
	}
	cmd := os.Args[1]
	if cmd != "lesson-mail-claim" && cmd != "lesson-mail-ack" && cmd != "lesson-mail-retry" {
		return false
	}
	db, err := openDB(env("PORTAL_DB", "portal.db"))
	if err == nil {
		defer db.Close()
		_, err = db.Exec(lessonMailSchema)
	}
	if err == nil && cmd == "lesson-mail-claim" && len(os.Args) == 2 {
		var job *lessonMail
		job, err = claimLessonMail(db, time.Now().Unix())
		if err == nil {
			err = json.NewEncoder(os.Stdout).Encode(job)
		}
	} else if err == nil && cmd != "lesson-mail-claim" && len(os.Args) == 4 {
		err = finishLessonMail(db, os.Args[2], os.Args[3], cmd == "lesson-mail-ack", time.Now().Unix())
	} else if err == nil {
		err = errors.New("invalid notification command")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "lesson notification operation failed")
		os.Exit(1)
	}
	return true
}
