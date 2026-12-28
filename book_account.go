package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

// This portal has a single owner. Never return this record in an API response.
type zAccount struct {
	Email, Password string
	Session         zSession
	Origins         []string
	Paused          bool
	LastRetry       int64
}

type zStatus struct {
	Mode    string   `json:"mode"`
	Origin  string   `json:"origin,omitempty"`
	Origins []string `json:"origins,omitempty"`
}

func validBookOrigin(origin string) bool {
	u, err := url.Parse(origin)
	return err == nil && u.Scheme == "https" && u.User == nil && u.Host != "" && u.Hostname() == u.Host && origin == "https://"+u.Host &&
		!strings.ContainsAny(u.Host, "*%\\") && strings.Contains(u.Host, ".")
}

func bookVault() (cipher.AEAD, []string, error) {
	key, err := hex.DecodeString(os.Getenv("PORTAL_ZLIBRARY_SECRET"))
	if err != nil || len(key) != 32 {
		return nil, nil, errZDisabled
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, errZDisabled
	}
	vault, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, nil, errZDisabled
	}
	var origins []string
	for _, item := range strings.Split(os.Getenv("PORTAL_ZLIBRARY_ORIGINS"), ",") {
		origin := strings.TrimSuffix(strings.TrimSpace(item), "/")
		if !validBookOrigin(origin) || slices.Contains(origins, origin) || len(origins) >= 5 {
			return nil, nil, errZDisabled
		}
		origins = append(origins, origin)
	}
	return vault, origins, nil
}

const bookAccountContext = "qizhan/books/zlibrary/v1"

func (a *app) saveBookAccount(record zAccount) error {
	vault, _, err := bookVault()
	if err != nil {
		return err
	}
	plain, err := json.Marshal(record)
	if err != nil {
		return errZDisabled
	}
	sealed := vault.Seal(nil, nil, plain, []byte(bookAccountContext))
	_, err = a.db.Exec("INSERT OR REPLACE INTO library_account(id,sealed) VALUES(1,?)", sealed)
	if err != nil {
		return errZDisabled
	}
	return nil
}

// The operator's existing single-origin session remains read-only. Changing
// the password destination list requires the owner to confirm it again.
func (a *app) readBookAccount() (zAccount, zStatus) {
	var account zAccount
	manual := zSession{Origin: strings.TrimRight(os.Getenv("PORTAL_ZLIBRARY_ORIGIN"), "/"), ID: os.Getenv("PORTAL_ZLIBRARY_USER_ID"), Key: os.Getenv("PORTAL_ZLIBRARY_USER_KEY")}
	if validBookOrigin(manual.Origin) && manual.ID != "" && manual.Key != "" {
		return zAccount{Session: manual}, zStatus{Mode: "manual", Origin: manual.Origin}
	}
	vault, origins, e := bookVault()
	var data []byte
	err := a.db.QueryRow("SELECT sealed FROM library_account WHERE id=1").Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		if e != nil {
			return account, zStatus{Mode: "disabled"}
		}
		return account, zStatus{Mode: "unbound", Origins: origins}
	}
	locked := zStatus{Mode: "locked"}
	if err != nil || e != nil {
		return account, locked
	}
	plain, e := vault.Open(nil, nil, data, []byte(bookAccountContext))
	if e != nil || json.Unmarshal(plain, &account) != nil || !slices.Equal(origins, account.Origins) || !slices.Contains(origins, account.Session.Origin) {
		return zAccount{}, locked
	}
	status := zStatus{Mode: "auto", Origins: origins, Origin: account.Session.Origin}
	if account.Paused {
		status.Mode = "paused"
	}
	return account, status
}

func (a *app) activeBookSession() (zSession, error) {
	record, status := a.readBookAccount()
	switch status.Mode {
	case "manual", "auto":
		return record.Session, nil
	case "paused":
		return zSession{}, errZLogin
	case "locked":
		return zSession{}, errZDisabled
	default:
		return zSession{}, errZUnbound
	}
}

func bookAccountError(w http.ResponseWriter, err error) {
	switch err {
	case errZUnbound:
		fail(w, 409, "请先绑定 Z-Library 账号，或从文件导入")
	case errZLogin:
		fail(w, 409, "Z-Library 未签发有效会话，请检查账号或在来源站确认登录后重新绑定。")
	case errZVerify:
		fail(w, 409, "Z-Library 登录时返回了网页或重定向。请在来源站确认是否需要验证，再手动绑定。")
	case errZLoginNetwork:
		fail(w, 409, "Z-Library 登录请求中断，未能确认结果，请稍后手动绑定。")
	case errZProfile:
		fail(w, 409, "Z-Library 登录成功，但未能通过账号资料校验。栖站没有保存这次登录，请稍后重试。")
	case errZIdentity:
		fail(w, 409, "Z-Library 返回的账号信息与绑定信息不一致，已停止绑定。")
	case errZExpired:
		fail(w, 409, "书源会话已失效，请更新授权")
	case errZUnavailable:
		fail(w, 502, "已授权的 Z-Library 入口暂时不可用，请稍后再试")
	default:
		fail(w, 503, "账号配置不可用，请检查服务器上的密钥和授权域名")
	}
}

func (a *app) renewBookSession(ctx context.Context, old zSession, cause error) (zSession, error) {
	s := &a.sources
	s.auth.Lock()
	defer s.auth.Unlock()
	record, status := a.readBookAccount()
	if status.Mode == "paused" {
		return zSession{}, errZLogin
	}
	if status.Mode != "auto" || record.Session.ID != old.ID || ctx.Err() != nil {
		return zSession{}, cause
	}
	if record.Session != old {
		return record.Session, nil
	} // Another request renewed it.
	if time.Since(time.Unix(record.LastRetry, 0)) < 5*time.Minute {
		return zSession{}, cause
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	exclude := ""
	if cause == errZUnavailable {
		exclude = old.Origin
	}
	if cause == errZExpired && record.Origins[0] != old.Origin {
		// Prefer the current origin when renewing a rejected session.
		i := slices.Index(record.Origins, old.Origin)
		record.Origins = slices.Clone(record.Origins)
		record.Origins[0], record.Origins[i] = record.Origins[i], record.Origins[0]
	}
	next, err := s.zLogin(ctx, record, exclude)
	if err == errZUnavailable {
		return zSession{}, err
	}
	record.Origins = status.Origins
	record.LastRetry = time.Now().Unix()
	record.Paused = err != nil
	if err == nil {
		record.Session = next
	}
	if e := a.saveBookAccount(record); e != nil {
		return zSession{}, e
	}
	return next, err
}

func (a *app) bookAccount(w http.ResponseWriter, r *http.Request) {
	s := &a.sources
	if r.Method == http.MethodGet {
		_, status := a.readBookAccount()
		jsonOut(w, 200, status)
		return
	}
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		fail(w, 405, "操作不支持")
		return
	}
	var arg struct {
		Email, Password string
		Origins         []string
	}
	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, 8192)
		if !decode(w, r, &arg) {
			return
		}
		arg.Email = strings.TrimSpace(arg.Email)
		if !strings.Contains(arg.Email, "@") || len(arg.Email) > 320 || len(arg.Password) == 0 || len(arg.Password) > 1024 {
			fail(w, 400, "请输入邮箱和密码")
			return
		}
	}
	s.auth.Lock()
	defer s.auth.Unlock()
	_, status := a.readBookAccount()
	if status.Mode == "manual" || status.Mode == "disabled" {
		bookAccountError(w, errZDisabled)
		return
	}
	s.mu.Lock()
	active := slices.ContainsFunc(s.queue, (*bookJob).active)
	s.mu.Unlock()
	if active {
		fail(w, 409, "请等添加任务完成，或先取消排队的书籍")
		return
	}
	if r.Method == http.MethodDelete {
		if _, err := a.db.Exec("DELETE FROM library_account WHERE id=1"); err != nil {
			bookAccountError(w, errZDisabled)
			return
		}
	} else {
		if len(status.Origins) == 0 || !slices.Equal(status.Origins, arg.Origins) {
			fail(w, 409, "授权域名已变更，请重新打开找书并确认")
			return
		}
		if time.Now().Before(s.bindAfter) {
			fail(w, 429, "请稍后再尝试绑定")
			return
		}
		s.bindAfter = time.Now().Add(30 * time.Second)
		account := zAccount{Email: arg.Email, Password: arg.Password, Origins: status.Origins}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		session, err := s.zLogin(ctx, account, "")
		if err != nil {
			bookAccountError(w, err)
			return
		}
		account.Session = session
		if err = a.saveBookAccount(account); err != nil {
			bookAccountError(w, err)
			return
		}
		s.bindAfter = time.Time{}
	}
	s.mu.Lock()
	s.results = nil
	s.queue = nil
	_, _ = a.db.Exec("DELETE FROM library_searches")
	s.mu.Unlock()
	_, status = a.readBookAccount()
	jsonOut(w, 200, status)
}
