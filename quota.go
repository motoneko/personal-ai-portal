package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const quotaSchema = `CREATE TABLE IF NOT EXISTS quota_resets (id TEXT PRIMARY KEY, account_id INTEGER NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, completed INTEGER, windows_reset INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS quota_reset_account ON quota_resets(account_id,status); CREATE UNIQUE INDEX IF NOT EXISTS quota_reset_active ON quota_resets(account_id) WHERE status IN ('pending','uncertain');`

var quotaRequestID = regexp.MustCompile(`^[a-zA-Z0-9_-]{16,80}$`)

type quotaAccount struct {
	ID                int64    `json:"id"`
	Name              string   `json:"name"`
	Platform          string   `json:"platform"`
	Status            string   `json:"status"`
	FiveHourRemaining *float64 `json:"fiveHourRemaining"`
	FiveHourResetAt   string   `json:"fiveHourResetAt"`
	SevenDayRemaining *float64 `json:"sevenDayRemaining"`
	SevenDayResetAt   string   `json:"sevenDayResetAt"`
	UsageUpdatedAt    string   `json:"usageUpdatedAt"`
	ResetCount        int64    `json:"resetCount"`
	ResetState        string   `json:"resetState,omitempty"`
}
type quotaOverview struct {
	Accounts        []quotaAccount `json:"accounts"`
	GeneratedAt     string         `json:"generatedAt"`
	ResetConfigured bool           `json:"resetConfigured"`
}
type quotaWindow struct {
	Used    float64 `json:"used_percent"`
	Seconds int64   `json:"limit_window_seconds"`
	ResetAt int64   `json:"reset_at"`
}
type quotaUsage struct {
	Limits *struct {
		Primary   *quotaWindow `json:"primary_window"`
		Secondary *quotaWindow `json:"secondary_window"`
	} `json:"rate_limit"`
	Credits *struct {
		Available int `json:"available_count"`
	} `json:"rate_limit_reset_credits"`
	FetchedAt int64 `json:"fetched_at"`
}
type quotaResetResult struct {
	Code    string      `json:"code"`
	Windows int         `json:"windows_reset"`
	Quota   *quotaUsage `json:"quota"`
	Warning string      `json:"warning_code"`
}

func (a *app) loadQuotaAccounts(ctx context.Context) (*quotaOverview, error) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.quota+"/api/accounts", nil)
	if err != nil {
		return nil, err
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("quota unavailable")
	}
	var out quotaOverview
	if err = json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&out); err != nil {
		return nil, err
	}
	if out.Accounts == nil {
		out.Accounts = []quotaAccount{}
	}
	out.ResetConfigured = a.quotaAdminKey != ""
	return &out, nil
}
func (a *app) quotaData(w http.ResponseWriter, r *http.Request) {
	data, err := a.loadQuotaAccounts(r.Context())
	if err != nil {
		fail(w, 502, "额度服务暂不可用")
		return
	}
	for i := range data.Accounts {
		n, state, err := a.quotaResetStats(data.Accounts[i].ID)
		if err != nil {
			fail(w, 500, "重置记录暂不可用")
			return
		}
		data.Accounts[i].ResetCount = n
		data.Accounts[i].ResetState = state
	}
	jsonOut(w, 200, data)
}
func (a *app) quotaResetStats(id int64) (int64, string, error) {
	var n int64
	var state string
	err := a.db.QueryRow("SELECT count(*) FROM quota_resets WHERE account_id=? AND status='succeeded'", id).Scan(&n)
	if err != nil {
		return 0, "", err
	}
	err = a.db.QueryRow("SELECT status FROM quota_resets WHERE account_id=? AND status IN ('pending','uncertain') LIMIT 1", id).Scan(&state)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return n, state, err
}

// A fixed endpoint and a dedicated scoped key keep the browser away from admin credentials.
// Never follow redirects with that credential or return upstream bodies/account data.
func (a *app) quotaUpstream(ctx context.Context, method string, id int64, action string, out any) (int, error) {
	var body io.Reader
	if method == http.MethodPost {
		body = bytes.NewReader([]byte("{}"))
	}
	req, err := http.NewRequestWithContext(ctx, method, fmt.Sprintf("%s/api/v1/admin/openai/accounts/%d/%s", a.upstream, id, action), body)
	if err != nil {
		return 0, err
	}
	req.Header.Set("x-api-key", a.quotaAdminKey)
	req.Header.Set("Content-Type", "application/json")
	client := *a.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return resp.StatusCode, errors.New("upstream rejected")
	}
	var envelope struct {
		Code *int            `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&envelope); err != nil {
		return 200, err
	}
	if envelope.Code == nil || *envelope.Code != 0 || len(envelope.Data) == 0 {
		return 200, errors.New("invalid upstream envelope")
	}
	return 200, json.Unmarshal(envelope.Data, out)
}
func quotaProjection(u *quotaUsage) map[string]any {
	out := map[string]any{"availableResets": nil, "fetchedAt": int64(0)}
	if u == nil {
		return out
	}
	out["fetchedAt"] = u.FetchedAt
	if u.Credits != nil && u.Credits.Available >= 0 {
		out["availableResets"] = u.Credits.Available
	}
	if u.Limits != nil {
		for _, v := range []*quotaWindow{u.Limits.Primary, u.Limits.Secondary} {
			if v == nil {
				continue
			}
			prefix := ""
			if v.Seconds == 18000 {
				prefix = "fiveHour"
			}
			if v.Seconds == 604800 {
				prefix = "sevenDay"
			}
			if prefix == "" {
				continue
			}
			remaining := max(0, min(100, 100-v.Used))
			out[prefix+"Remaining"] = remaining
			if v.ResetAt > 0 {
				out[prefix+"ResetAt"] = time.Unix(v.ResetAt, 0).UTC().Format(time.RFC3339)
			}
		}
	}
	return out
}
func (a *app) quotaAccountAction(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/portal-api/quota/"), "/")
	if len(parts) != 1 && !(len(parts) == 2 && parts[1] == "reset") {
		fail(w, 404, "接口不存在")
		return
	}
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || id <= 0 {
		fail(w, 400, "账号无效")
		return
	}
	isReset := len(parts) == 2
	if (!isReset && r.Method != "GET") || (isReset && r.Method != "POST") {
		fail(w, 405, "不支持此方法")
		return
	}
	if a.quotaAdminKey == "" {
		fail(w, 503, "额度 Reset 尚未配置")
		return
	}
	data, err := a.loadQuotaAccounts(r.Context())
	if err != nil {
		fail(w, 502, "额度服务暂不可用")
		return
	}
	found := false
	for _, acc := range data.Accounts {
		if acc.ID == id && acc.Platform == "openai" {
			found = true
			break
		}
	}
	if !found {
		fail(w, 404, "账号不存在或不支持额度 Reset")
		return
	}
	if isReset {
		a.resetQuota(w, r, id)
		return
	}
	n, state, err := a.quotaResetStats(id)
	if err != nil {
		fail(w, 500, "重置记录暂不可用")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	var usage quotaUsage
	_, err = a.quotaUpstream(ctx, "GET", id, "quota", &usage)
	out := quotaProjection(&usage)
	out["resetCount"] = n
	out["resetState"] = state
	if err != nil {
		out["availableResets"] = nil
		out["readError"] = "无法读取可用 Reset 次数，请稍后刷新"
	}
	jsonOut(w, 200, out)
}
func (a *app) resetQuota(w http.ResponseWriter, r *http.Request, id int64) {
	var in struct {
		RequestID string `json:"requestId"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !quotaRequestID.MatchString(in.RequestID) {
		fail(w, 400, "重置请求编号无效")
		return
	}
	var existingID int64
	var existingStatus string
	err := a.db.QueryRow("SELECT account_id,status FROM quota_resets WHERE id=?", in.RequestID).Scan(&existingID, &existingStatus)
	if err == nil {
		if existingID != id {
			fail(w, 409, "请求编号已用于其他账号")
			return
		}
		a.quotaResetOutcome(w, id, existingStatus)
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		fail(w, 500, "重置记录暂不可用")
		return
	}
	// Reserve this account before any credit-consuming request; also survives process restarts.
	_, err = a.db.Exec("INSERT INTO quota_resets(id,account_id,status,created) VALUES(?,?,'pending',?)", in.RequestID, id, time.Now().Unix())
	if err != nil {
		fail(w, 409, "该账号正在重置或上次结果待确认，请先刷新查看")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	finish := func(status string, windows int) bool {
		_, e := a.db.Exec("UPDATE quota_resets SET status=?,completed=?,windows_reset=? WHERE id=?", status, time.Now().Unix(), windows, in.RequestID)
		return e == nil
	}
	var usage quotaUsage
	_, err = a.quotaUpstream(ctx, "GET", id, "quota", &usage)
	if err != nil || usage.Credits == nil || usage.Credits.Available < 1 {
		finish("failed", 0)
		fail(w, 409, "没有可用 Reset 次数，或暂时无法核实，请刷新后再试")
		return
	}
	var result quotaResetResult
	status, err := a.quotaUpstream(ctx, "POST", id, "reset-quota", &result)
	if err != nil {
		// A timeout/5xx/malformed success could have spent a credit. Do not retry automatically.
		state := "uncertain"
		if status >= 400 && status < 500 {
			state = "failed"
		}
		if !finish(state, 0) {
			fail(w, 500, "重置结果保存异常，请核对 Sub2API，勿重复提交")
			return
		}
		if state == "failed" {
			fail(w, 502, "Sub2API 拒绝了本次重置，请刷新额度后查看")
			return
		}
		a.quotaResetOutcome(w, id, state)
		return
	}
	if result.Code != "success" {
		finish("uncertain", 0)
		a.quotaResetOutcome(w, id, "uncertain")
		return
	}
	if !finish("succeeded", result.Windows) {
		fail(w, 500, "额度已重置，但记录保存失败，请核对 Sub2API，勿重复提交")
		return
	}
	n, state, err := a.quotaResetStats(id)
	if err != nil {
		fail(w, 500, "额度已重置，次数暂时无法读取，请刷新页面")
		return
	}
	out := quotaProjection(result.Quota)
	out["resetCount"] = n
	out["resetState"] = state
	out["status"] = "succeeded"
	out["windowsReset"] = result.Windows
	if result.Warning != "" {
		out["warning"] = "额度重置成功，部分缓存或账号状态更新尚未完成，请刷新核对"
	}
	jsonOut(w, 200, out)
}
func (a *app) quotaResetOutcome(w http.ResponseWriter, id int64, status string) {
	n, state, err := a.quotaResetStats(id)
	if err != nil {
		fail(w, 500, "重置记录暂不可用")
		return
	}
	jsonOut(w, 200, map[string]any{"status": status, "resetCount": n, "resetState": state})
}
