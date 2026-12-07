package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAlbumListParamsByYear(t *testing.T) {
	cases := []struct {
		q        string
		ok       bool
		from, to string
	}{
		{"type=byYear&fromYear=9999&toYear=0", true, "9999", "0"},
		{"type=byYear&fromYear=1990&toYear=1999", true, "1990", "1999"},
		{"type=byYear&fromYear=1990", false, "", ""},
		{"type=byYear&fromYear=-1&toYear=2000", false, "", ""},
		{"type=byYear&fromYear=x&toYear=2000", false, "", ""},
		{"type=byYear&fromYear=10000&toYear=2000", false, "", ""},
		{"type=newest&fromYear=1990&toYear=1999", true, "", ""},
	}
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodGet, "/api/music/albums?"+c.q, nil)
		q, ok := albumListParams(r)
		if ok != c.ok {
			t.Fatalf("%q: ok=%v, want %v", c.q, ok, c.ok)
		}
		if ok && (q.Get("fromYear") != c.from || q.Get("toYear") != c.to) {
			t.Fatalf("%q: got from=%q to=%q", c.q, q.Get("fromYear"), q.Get("toYear"))
		}
	}
}
