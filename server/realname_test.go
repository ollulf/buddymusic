package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStoreFriendsRealName(t *testing.T) {
	a := newTestApp(t)
	s := a.store
	now := time.Now()
	s.TouchSeen("ann", now, "Mac · Firefox")
	s.TouchSeen("bob", now, "Mac · Firefox")
	if err := s.SetRealName("ann", "Ann Smith"); err != nil {
		t.Fatal(err)
	}
	list, err := s.Friends("max", now)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]Friend{}
	for _, f := range list {
		got[f.User] = f
	}
	if got["ann"].Name != "Ann Smith" || got["bob"].Name != "" {
		t.Fatalf("names: %+v", list)
	}
	if err := s.SetRealName("ann", ""); err != nil {
		t.Fatal(err)
	}
	list, _ = s.Friends("max", now)
	for _, f := range list {
		if f.Name != "" {
			t.Fatalf("cleared: %+v", f)
		}
	}
	var n int
	s.db.QueryRow(`SELECT COUNT(*) FROM user_prefs WHERE user = 'ann' AND name IS NULL`).Scan(&n)
	if n != 1 {
		t.Fatal("empty name should be stored as NULL")
	}
}

func TestPutNameHandler(t *testing.T) {
	a := newTestApp(t)
	max := login(t, a)
	boss := loginAs(t, a, "boss", "bosspw")
	call := func(c *http.Cookie, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if c != nil {
			req.AddCookie(c)
		}
		return do(t, a.Routes(), req)
	}
	call(boss, "GET", "/api/me", "")
	if rec := call(max, "PUT", "/api/me/name", `{"name":"  Max   Muster  "}`); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"Max Muster"`) {
		t.Fatalf("put %d %s", rec.Code, rec.Body)
	}
	var me struct{ Name string }
	json.Unmarshal(call(max, "GET", "/api/me", "").Body.Bytes(), &me)
	if me.Name != "Max Muster" {
		t.Fatalf("me name %q", me.Name)
	}
	var out struct{ Friends []Friend }
	json.Unmarshal(call(boss, "GET", "/api/friends", "").Body.Bytes(), &out)
	if len(out.Friends) != 1 || out.Friends[0].Name != "Max Muster" {
		t.Fatalf("friends: %+v", out.Friends)
	}
	if rec := call(max, "PUT", "/api/me/name", `{"name":"`+strings.Repeat("x", 41)+`"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("too long %d", rec.Code)
	}
	if rec := call(max, "PUT", "/api/me/name", `{"name":"a\u0007b"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("control %d", rec.Code)
	}
	if rec := call(max, "PUT", "/api/me/name", `{"name":""}`); rec.Code != 200 {
		t.Fatalf("clear %d", rec.Code)
	}
	me.Name = "x"
	json.Unmarshal(call(max, "GET", "/api/me", "").Body.Bytes(), &me)
	if me.Name != "" {
		t.Fatalf("cleared me name %q", me.Name)
	}
	if rec := call(nil, "PUT", "/api/me/name", `{"name":"x"}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anon %d", rec.Code)
	}
}

func TestMigrateUserPrefsName(t *testing.T) {
	a := newTestApp(t)
	db := a.store.db
	if _, err := db.Exec(`DROP TABLE user_prefs; CREATE TABLE user_prefs (user TEXT PRIMARY KEY, share_listening INTEGER NOT NULL DEFAULT 1)`); err != nil {
		t.Fatal(err)
	}
	if err := migrateUserPrefs(db); err != nil {
		t.Fatal(err)
	}
	if err := migrateUserPrefs(db); err != nil {
		t.Fatal(err)
	}
	if err := a.store.SetRealName("ann", "Ann"); err != nil || a.store.RealName("ann") != "Ann" {
		t.Fatalf("after migrate: %v", err)
	}
}
