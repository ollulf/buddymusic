package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAlbumEditByUploader(t *testing.T) {
	a, _ := ownerDeleteApp(t)
	rec := editReq(t, a, login(t, a), "mine", `{"vinyl":true}`)
	if rec.Code != 200 {
		t.Fatalf("owner edit: %d %s", rec.Code, rec.Body)
	}
	rec = authed(t, a, httptest.NewRequest("DELETE", "/api/admin/album/mine/back", nil))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("owner back delete: %d %s", rec.Code, rec.Body)
	}
}

func TestAlbumEditNotOwner(t *testing.T) {
	a, _ := ownerDeleteApp(t)
	for _, id := range []string{"theirs", "mixed", "old"} {
		rec := editReq(t, a, login(t, a), id, `{"vinyl":true}`)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "not-owner") {
			t.Fatalf("%s edit: %d %s", id, rec.Code, rec.Body)
		}
		rec = authed(t, a, httptest.NewRequest("PUT", "/api/admin/album/"+id+"/back", strings.NewReader("x")))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "not-owner") {
			t.Fatalf("%s back put: %d %s", id, rec.Code, rec.Body)
		}
		rec = authed(t, a, httptest.NewRequest("DELETE", "/api/admin/album/"+id+"/back", nil))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "not-owner") {
			t.Fatalf("%s back delete: %d %s", id, rec.Code, rec.Body)
		}
	}
}

func TestAlbumEditAdminAnyAlbum(t *testing.T) {
	a, _ := ownerDeleteApp(t)
	rec := editReq(t, a, loginAs(t, a, "boss", "bosspw"), "mixed", `{"vinyl":true}`)
	if rec.Code != 200 {
		t.Fatalf("admin edit: %d %s", rec.Code, rec.Body)
	}
	rec = adminReq(t, a, "DELETE", "/api/admin/album/old/back")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("admin back delete: %d %s", rec.Code, rec.Body)
	}
}
