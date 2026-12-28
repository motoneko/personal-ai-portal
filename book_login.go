package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var (
	errZUnavailable  = errors.New("book source unreachable")
	errZExpired      = errors.New("book session expired")
	errZLogin        = errors.New("book account needs attention")
	errZVerify       = errors.New("book login returned an interactive page or redirect")
	errZLoginNetwork = errors.New("book login request interrupted")
	errZProfile      = errors.New("book login succeeded but profile was not verified")
	errZIdentity     = errors.New("book account identity mismatch")
	errZDisabled     = errors.New("book account unavailable")
	errZUnbound      = errors.New("book account not bound")
)

type zSession struct{ Origin, ID, Key string }

func (s zSession) owner() string { return digest(s.Origin + "\x00" + s.ID) }

type zEnvelope struct {
	Success *int
	Error   string
}

func (e zEnvelope) failed() bool { return e.Success != nil && *e.Success != 1 }
func (e zEnvelope) expired() bool {
	if e.Success == nil || *e.Success != 0 {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(e.Error)) {
	case "invalid credentials", "please login":
		return true
	}
	return false
}

// Requests never follow redirects, including 307/308 replays of a login form.
// The only source of origins is the server configuration.
func (s *bookSources) zRequest(ctx context.Context, session zSession, path string, body url.Values) (*http.Response, error) {
	method := "GET"
	var reader io.Reader
	if body != nil {
		method = "POST"
		reader = strings.NewReader(body.Encode())
	}
	req, err := http.NewRequestWithContext(ctx, method, session.Origin+path, reader)
	if err != nil || req.URL.Scheme != "https" || req.URL.User != nil || "https://"+req.URL.Host != session.Origin || !strings.HasPrefix(path, "/") {
		return nil, errors.New("unexpected origin")
	}
	req.Header.Set("User-Agent", "QizhanBooks/1.0")
	if strings.HasPrefix(path, "/eapi/") {
		req.Header.Set("Accept", "application/json")
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if session.ID != "" {
		// The profile endpoint can reject header-only authentication. Send
		// just this session pair, never a cookie jar from a different origin.
		id := &http.Cookie{Name: "remix_userid", Value: session.ID}
		key := &http.Cookie{Name: "remix_userkey", Value: session.Key}
		if session.Key == "" || id.Valid() != nil || key.Valid() != nil {
			return nil, errZExpired
		}
		req.AddCookie(id)
		req.AddCookie(key)
		req.Header.Set("Remix-Userid", session.ID)
		req.Header.Set("Remix-Userkey", session.Key)
	}
	client := http.Client{Transport: s.transport, Timeout: 58 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, errZUnavailable
	}
	if resp.StatusCode == http.StatusOK {
		return resp, nil
	}
	defer resp.Body.Close()
	if path == "/eapi/user/login" && (resp.StatusCode >= 300 && resp.StatusCode < 400 ||
		strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html")) {
		return nil, errZVerify
	}
	switch resp.StatusCode {
	case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden:
		var e zEnvelope
		if json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&e) == nil && e.expired() {
			return nil, errZExpired
		}
	case 301, 302, 303, 307, 308, 502, 503, 504:
		return nil, errZUnavailable
	}
	return nil, errors.New("book source rejected request")
}

// Probe anonymously. An advertised domain is never sufficient to grant trust.
// A proxy, redirector or unknown host from the response cannot join the list.
func (s *bookSources) zAvailable(ctx context.Context, origin string) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	res, e := s.zRequest(ctx, zSession{Origin: origin}, "/eapi/info/domains", nil)
	if e != nil {
		return false
	}
	defer res.Body.Close()
	var data struct {
		Success int
		Domains []struct {
			Domain                         string
			ContentAvailable, IsRedirector bool
		}
	}
	if json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&data) != nil || data.Success != 1 {
		return false
	}
	for _, d := range data.Domains {
		if "https://"+d.Domain == origin && d.ContentAvailable && !d.IsRedirector {
			return true
		}
	}
	return false
}

type zUserReply struct {
	Success int
	User    struct {
		ID        json.Number
		Email     string
		Key       string `json:"remix_userkey"`
		LegacyKey string `json:"remix_user_key"`
	}
}

func (s *bookSources) zUser(ctx context.Context, session zSession, path string, form url.Values, email string) (zUserReply, error) {
	var result zUserReply
	resp, err := s.zRequest(ctx, session, path, form)
	if err != nil {
		if err == errZVerify {
			return result, err
		}
		if err == errZUnavailable {
			return result, errZLoginNetwork
		}
		return result, errZLogin
	}
	defer resp.Body.Close()
	if json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&result) != nil {
		if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
			return result, errZVerify
		}
		return result, errZLogin
	}
	if result.Success != 1 || !bookNumber(result.User.ID.String()) {
		return result, errZLogin
	}
	if result.User.Email != "" && !strings.EqualFold(result.User.Email, email) {
		return result, errZIdentity
	}
	return result, nil
}

// Pick a reachable, previously approved origin before making exactly one
// password submission. A rejection or an ambiguous response ends the attempt.
func (s *bookSources) zLogin(ctx context.Context, account zAccount, exclude string) (zSession, error) {
	for _, origin := range account.Origins {
		if origin == exclude || !s.zAvailable(ctx, origin) {
			continue
		}
		session := zSession{Origin: origin}
		login, err := s.zUser(ctx, session, "/eapi/user/login", url.Values{"email": {account.Email}, "password": {account.Password}}, account.Email)
		if err != nil {
			return zSession{}, err
		}
		session.ID = login.User.ID.String()
		session.Key = login.User.Key
		if session.Key == "" {
			session.Key = login.User.LegacyKey
		}
		if session.Key == "" || len(session.Key) > 2048 || strings.ContainsAny(session.Key, "\r\n") {
			return zSession{}, errZLogin
		}
		if account.Session.ID != "" && session.ID != account.Session.ID {
			return zSession{}, errZIdentity
		}
		profile, err := s.zUser(ctx, session, "/eapi/user/profile", nil, account.Email)
		if err == errZIdentity || err == nil && profile.User.ID.String() != session.ID {
			return zSession{}, errZIdentity
		}
		if err != nil {
			return zSession{}, errZProfile
		}
		return session, nil
	}
	return zSession{}, errZUnavailable
}
