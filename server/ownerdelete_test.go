package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func ownerDeleteApp(t *testing.T) (*App, map[string]string) {
	t.Helper()
	paths := map[string]string{
		"s1": "max/A/Mine/01 - One.mp3", "s2": "max/A/Mine/02 - Two.mp3",
		"s3": "boss/B/Theirs/01 - One.mp3",
		"s4": "Shared/Mix/01 - A.mp3", "s5": "Shared/Mix/02 - B.mp3",
		"s6": "old/C/Old/01 - One.mp3",
	}
	a := newTestAppWith(t, songNav(paths, map[string][]string{
		"mine": {"s1", "s2"}, "theirs": {"s3"}, "mixed": {"s4", "s5"}, "old": {"s6"},
	}))
	for _, p := range paths {
		writeFile(t, filepath.Join(a.cfg.LibraryDir(), p))
	}
	saveLibUpload(t, a, "u1", "max", "in-library", paths["s1"], 1)
	saveLibUpload(t, a, "u2", "max", "in-library", paths["s2"], 2)
	saveLibUpload(t, a, "u3", "boss", "in-library", paths["s3"], 3)
	saveLibUpload(t, a, "u4", "max", "in-library", paths["s4"], 4)
	saveLibUpload(t, a, "u5", "boss", "in-library", paths["s5"], 5)
	return a, paths
}

func TestDeleteAlbumByUploader(t *testing.T) {
	a, paths := ownerDeleteApp(t)
	rec := authed(t, a, httptest.NewRequest("DELETE", "/api/music/album/mine", nil))
	if rec.Code != 200 || exists(filepath.Join(a.cfg.LibraryDir(), paths["s1"])) {
		t.Fatalf("owner delete: %d %s", rec.Code, rec.Body)
	}
}

func TestDeleteAlbumNotOwner(t *testing.T) {
	a, paths := ownerDeleteApp(t)
	for _, id := range []string{"theirs", "mixed", "old"} {
		rec := authed(t, a, httptest.NewRequest("DELETE", "/api/music/album/"+id, nil))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "not-owner") {
			t.Fatalf("%s: %d %s", id, rec.Code, rec.Body)
		}
	}
	for _, p := range []string{"s3", "s4", "s5", "s6"} {
		if !exists(filepath.Join(a.cfg.LibraryDir(), paths[p])) {
			t.Fatalf("%s deleted", p)
		}
	}
	rec := adminReq(t, a, "DELETE", "/api/music/album/mixed")
	if rec.Code != 200 || exists(filepath.Join(a.cfg.LibraryDir(), paths["s4"])) {
		t.Fatalf("admin delete: %d %s", rec.Code, rec.Body)
	}
}

func TestDeleteTrackStaysAdminOnlyForUploader(t *testing.T) {
	a, paths := ownerDeleteApp(t)
	rec := authed(t, a, httptest.NewRequest("DELETE", "/api/music/track/s1", nil))
	if rec.Code != http.StatusForbidden || !exists(filepath.Join(a.cfg.LibraryDir(), paths["s1"])) {
		t.Fatalf("track: %d %s", rec.Code, rec.Body)
	}
}

func TestDeleteAlbumGarbledFolderByUploader(t *testing.T) {
	tagPaths := map[string]string{
		"s1": "Ixi/Wählt NDW: Neue Deutsche Welle/01 - Hurra, hurra, die Schule brennt.flac",
		"s2": "Ixi/Wählt NDW: Neue Deutsche Welle/05 - Eine Königin mit Rädern untendran.flac",
	}
	a := newTestAppWith(t, songNav(tagPaths, map[string][]string{"ndw": {"s1", "s2"}}))
	dir := "max/Ixi/WÃ¤hlt NDW_ Neue Deutsche Welle"
	real := []string{
		dir + "/01 - Hurra, hurra, die Schule brennt.flac",
		dir + "/05 - Eine Königin mit Rädern untendran.flac",
	}
	for i, p := range real {
		writeFile(t, filepath.Join(a.cfg.LibraryDir(), p))
		saveLibUpload(t, a, fmt.Sprintf("u%d", i), "max", "in-library", p, int64(i+1))
	}
	other := filepath.Join(a.cfg.LibraryDir(), "max/Ixi/Other/01 - Hurra, hurra, die Schule brennt.flac")
	writeFile(t, other)
	rec := authed(t, a, httptest.NewRequest("DELETE", "/api/music/album/ndw", nil))
	if rec.Code != 200 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	for _, p := range real {
		if exists(filepath.Join(a.cfg.LibraryDir(), p)) {
			t.Fatalf("%s not deleted", p)
		}
		matches, _ := filepath.Glob(filepath.Join(a.cfg.MusicRoot, "_trash", "*-ndw", p))
		if len(matches) != 1 {
			t.Fatalf("not in trash: %s", p)
		}
	}
	if !exists(other) {
		t.Fatal("other album touched")
	}
}

func TestFolderKeyGarbled(t *testing.T) {
	if folderKey("WÃ¤hlt NDW_ Neue Deutsche Welle") != folderKey("Wählt NDW: Neue Deutsche Welle") {
		t.Fatal("garbled folder does not match tag name")
	}
	if folderKey("Café") != "Café" || folderKey("Other") == folderKey("Wählt NDW: Neue Deutsche Welle") {
		t.Fatal("folder key changed a normal name")
	}
}
