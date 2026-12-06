package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestPublicPlaylistCollab(t *testing.T) {
	a := newTestAppWith(t, fakePlaylists())
	max := loginAs(t, a, "max", "secret")
	boss := loginAs(t, a, "boss", "bosspw")
	summary := func(c *http.Cookie) string {
		t.Helper()
		rec := asUser(t, a, c, "GET", "/api/music/playlist/pl-boss-pub", "")
		var pl struct {
			Entry []map[string]string `json:"entry"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &pl) != nil {
			t.Fatalf("get %d: %s", rec.Code, rec.Body)
		}
		var parts []string
		for _, e := range pl.Entry {
			parts = append(parts, e["id"]+"@"+e["addedBy"])
		}
		return strings.Join(parts, ",")
	}

	if rec := asUser(t, a, max, "POST", "/api/music/playlist/pl-boss-pub/songs", `{"songIds":["s2","s4"]}`); rec.Code != 200 {
		t.Fatalf("non-owner add to public: %d %s", rec.Code, rec.Body)
	}
	if rec := asUser(t, a, boss, "POST", "/api/music/playlist/pl-boss-pub/songs", `{"songIds":["s3"]}`); rec.Code != 200 {
		t.Fatalf("owner add: %d %s", rec.Code, rec.Body)
	}
	if got := summary(max); got != "s1@boss,s2@max,s4@max,s3@boss" {
		t.Fatalf("added-by: %s", got)
	}
	if rec := asUser(t, a, max, "POST", "/api/music/playlist/pl-boss-priv/songs", `{"songIds":["s2"]}`); rec.Code != 404 && rec.Code != 403 {
		t.Fatalf("non-owner add to private: %d", rec.Code)
	}
	if rec := asUser(t, a, boss, "PATCH", "/api/music/playlist/pl-boss-pub", `{"public":false}`); rec.Code != 200 {
		t.Fatalf("make private: %d", rec.Code)
	}
	if rec := asUser(t, a, max, "POST", "/api/music/playlist/pl-boss-pub/songs", `{"songIds":["s4"]}`); rec.Code != 404 && rec.Code != 403 {
		t.Fatalf("add after made private: %d", rec.Code)
	}
	if rec := asUser(t, a, boss, "PATCH", "/api/music/playlist/pl-boss-pub", `{"public":true}`); rec.Code != 200 {
		t.Fatalf("make public: %d", rec.Code)
	}
	if rec := asUser(t, a, max, "DELETE", "/api/music/playlist/pl-boss-pub/songs/0?songId=s1", ""); rec.Code != 403 {
		t.Fatalf("remove owner's song: %d", rec.Code)
	}
	if rec := asUser(t, a, max, "DELETE", "/api/music/playlist/pl-boss-pub/songs/3?songId=s3", ""); rec.Code != 403 {
		t.Fatalf("remove other's song: %d", rec.Code)
	}
	if rec := asUser(t, a, max, "DELETE", "/api/music/playlist/pl-boss-pub/songs/2?songId=s2", ""); rec.Code != 409 {
		t.Fatalf("stale index: %d", rec.Code)
	}
	if rec := asUser(t, a, max, "DELETE", "/api/music/playlist/pl-boss-pub/songs/2?songId=s4", ""); rec.Code != 200 {
		t.Fatalf("remove own addition: %d %s", rec.Code, rec.Body)
	}
	if got := summary(boss); got != "s1@boss,s2@max,s3@boss" {
		t.Fatalf("after own removal: %s", got)
	}
	if rec := asUser(t, a, boss, "DELETE", "/api/music/playlist/pl-boss-pub/songs/1?songId=s2", ""); rec.Code != 200 {
		t.Fatalf("owner removes collaborator's song: %d %s", rec.Code, rec.Body)
	}
	if got := summary(boss); got != "s1@boss,s3@boss" {
		t.Fatalf("after owner removal: %s", got)
	}
	for _, c := range []struct{ method, target, body string }{
		{"PATCH", "/api/music/playlist/pl-boss-pub", `{"public":false}`},
		{"PUT", "/api/music/playlist/pl-boss-pub/songs", `{"songIds":["s3"]}`},
		{"DELETE", "/api/music/playlist/pl-boss-pub", ""},
	} {
		if rec := asUser(t, a, max, c.method, c.target, c.body); rec.Code != 403 {
			t.Fatalf("%s %s by collaborator: %d", c.method, c.target, rec.Code)
		}
	}
}

func TestPlaylistAddedBy(t *testing.T) {
	adds := []playlistAdd{{Seq: 1, Song: "a", User: "max"}, {Seq: 2, Song: "b", User: "eva"}, {Seq: 3, Song: "a", User: "eva"}}
	users, seqs := playlistAddedBy("Boss", []string{"a", "c", "a", "b"}, adds)
	if strings.Join(users, ",") != "max,boss,eva,eva" || seqs[1] != 0 || seqs[2] != 3 {
		t.Fatalf("added-by: %v %v", users, seqs)
	}
	users, _ = playlistAddedBy("boss", []string{"a", "a", "a"}, adds[:1])
	if strings.Join(users, ",") != "boss,boss,max" {
		t.Fatalf("older entries: %v", users)
	}
}

func TestPlaylistAddSkipsDuplicates(t *testing.T) {
	a := newTestAppWith(t, fakePlaylists())
	max := loginAs(t, a, "max", "secret")
	boss := loginAs(t, a, "boss", "bosspw")
	songs := func() string {
		t.Helper()
		rec := asUser(t, a, boss, "GET", "/api/music/playlist/pl-boss-pub", "")
		var pl struct {
			Entry []map[string]string `json:"entry"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &pl) != nil {
			t.Fatalf("get %d: %s", rec.Code, rec.Body)
		}
		var parts []string
		for _, e := range pl.Entry {
			parts = append(parts, e["id"]+"@"+e["addedBy"])
		}
		return strings.Join(parts, ",")
	}
	add := func(c *http.Cookie, body string, added, skipped int) {
		t.Helper()
		rec := asUser(t, a, c, "POST", "/api/music/playlist/pl-boss-pub/songs", body)
		var out struct {
			Added   int `json:"added"`
			Skipped int `json:"skipped"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Added != added || out.Skipped != skipped {
			t.Fatalf("add %s: %d %s", body, rec.Code, rec.Body)
		}
	}

	add(boss, `{"songIds":["s1"]}`, 0, 1)
	add(max, `{"songIds":["s1"]}`, 0, 1)
	if got := songs(); got != "s1@boss" {
		t.Fatalf("song already in playlist added again: %s", got)
	}
	add(max, `{"songIds":["s2","s2","s1","s3"]}`, 2, 2)
	if got := songs(); got != "s1@boss,s2@max,s3@max" {
		t.Fatalf("duplicates within one request: %s", got)
	}
	add(boss, `{"songIds":["s4","s4"]}`, 1, 1)
	if got := songs(); got != "s1@boss,s2@max,s3@max,s4@boss" {
		t.Fatalf("owner duplicates within one request: %s", got)
	}
}
