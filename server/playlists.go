package main

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type playlistInfo struct {
	ID        string `json:"id"`
	Owner     string `json:"owner"`
	SongCount int    `json:"songCount"`
	Public    bool   `json:"public"`
	Entry     []struct {
		ID string `json:"id"`
	} `json:"entry"`
}

func (info playlistInfo) songIDs() []string {
	ids := make([]string, len(info.Entry))
	for i, e := range info.Entry {
		ids[i] = e.ID
	}
	return ids
}

func writeNavError(w http.ResponseWriter, what string, err error) {
	switch {
	case errors.Is(err, ErrBadLogin):
		writeError(w, http.StatusUnauthorized, "unauthorized")
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, "not-found")
	case errors.Is(err, ErrForbidden):
		writeError(w, http.StatusForbidden, "not-owner")
	default:
		log.Printf("music %s: %v", what, err)
		writeError(w, http.StatusBadGateway, "navidrome-unreachable")
	}
}

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "bad-request")
		return false
	}
	return true
}

func cleanName(s string) (string, bool) {
	s = strings.TrimSpace(s)
	return s, s != "" && len(s) <= 200
}

func validIDs(ids []string) bool {
	if len(ids) > 5000 {
		return false
	}
	for _, id := range ids {
		if !validID(id) {
			return false
		}
	}
	return true
}

func (a *App) loadPlaylist(w http.ResponseWriter, r *http.Request) (SubsonicCreds, playlistInfo, []byte, bool) {
	var info playlistInfo
	id := r.PathValue("id")
	if !validID(id) {
		writeError(w, http.StatusBadRequest, "bad-request")
		return SubsonicCreds{}, info, nil, false
	}
	creds, err := a.sessionCreds(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return creds, info, nil, false
	}
	body, err := a.nav.raw(r.Context(), "getPlaylist.view", "playlist", creds, url.Values{"id": {id}})
	if err != nil {
		writeNavError(w, "getPlaylist.view", err)
		return creds, info, nil, false
	}
	if err := json.Unmarshal(body, &info); err != nil || info.ID == "" {
		writeError(w, http.StatusNotFound, "not-found")
		return creds, info, nil, false
	}
	return creds, info, body, true
}

func (a *App) ownPlaylist(w http.ResponseWriter, r *http.Request, user string) (SubsonicCreds, playlistInfo, bool) {
	creds, info, _, ok := a.loadPlaylist(w, r)
	if !ok {
		return creds, info, false
	}
	if !strings.EqualFold(info.Owner, user) {
		writeError(w, http.StatusForbidden, "not-owner")
		return creds, info, false
	}
	return creds, info, true
}

func (a *App) handlePlaylistCreate(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Name    string   `json:"name"`
		SongIDs []string `json:"songIds"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	name, ok := cleanName(in.Name)
	if !ok || !validIDs(in.SongIDs) {
		writeError(w, http.StatusBadRequest, "bad-request")
		return
	}
	creds, err := a.sessionCreds(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	body, err := a.nav.raw(r.Context(), "createPlaylist.view", "playlist", creds, url.Values{"name": {name}, "songId": in.SongIDs})
	if err != nil {
		writeNavError(w, "createPlaylist.view", err)
		return
	}
	var info playlistInfo
	json.Unmarshal(body, &info)
	if info.ID != "" {
		if _, err := a.nav.raw(r.Context(), "updatePlaylist.view", "", creds, url.Values{"playlistId": {info.ID}, "public": {"false"}}); err != nil {
			log.Printf("music make playlist private: %v", err)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusCreated)
	w.Write(body)
}

func (a *App) handlePlaylistUpdate(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Name   *string `json:"name"`
		Public *bool   `json:"public"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	q := url.Values{}
	if in.Name != nil {
		name, ok := cleanName(*in.Name)
		if !ok {
			writeError(w, http.StatusBadRequest, "bad-request")
			return
		}
		q.Set("name", name)
	}
	if in.Public != nil {
		q.Set("public", strconv.FormatBool(*in.Public))
	}
	creds, info, ok := a.ownPlaylist(w, r, user)
	if !ok {
		return
	}
	q.Set("playlistId", info.ID)
	if _, err := a.nav.raw(r.Context(), "updatePlaylist.view", "", creds, q); err != nil {
		writeNavError(w, "updatePlaylist.view", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": info.ID})
}

func (a *App) handlePlaylistDelete(w http.ResponseWriter, r *http.Request, user string) {
	creds, info, ok := a.ownPlaylist(w, r, user)
	if !ok {
		return
	}
	if _, err := a.nav.raw(r.Context(), "deletePlaylist.view", "", creds, url.Values{"id": {info.ID}}); err != nil {
		writeNavError(w, "deletePlaylist.view", err)
		return
	}
	if err := a.store.DeletePlaylistAdds(info.ID); err != nil {
		log.Printf("playlist adds cleanup: %v", err)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) playlistWriter(info playlistInfo, user string, creds SubsonicCreds) SubsonicCreds {
	if strings.EqualFold(info.Owner, user) {
		return creds
	}
	return NewCreds(a.cfg.ScanUser, a.cfg.ScanPassword)
}

func (a *App) handlePlaylistGet(w http.ResponseWriter, r *http.Request, user string) {
	_, info, body, ok := a.loadPlaylist(w, r)
	if !ok {
		return
	}
	var full map[string]json.RawMessage
	var entries []map[string]json.RawMessage
	adds, err := a.store.PlaylistAdds(info.ID)
	if err == nil {
		err = json.Unmarshal(body, &full)
	}
	if err == nil && full["entry"] != nil {
		err = json.Unmarshal(full["entry"], &entries)
	}
	if err != nil {
		log.Printf("playlist added-by: %v", err)
		writeJSON(w, http.StatusOK, json.RawMessage(body))
		return
	}
	users, _ := playlistAddedBy(info.Owner, info.songIDs(), adds)
	for i, e := range entries {
		if i < len(users) {
			b, _ := json.Marshal(users[i])
			e["addedBy"] = b
		}
	}
	if entries != nil {
		full["entry"], _ = json.Marshal(entries)
	}
	writeJSON(w, http.StatusOK, full)
}

func newPlaylistSongs(existing, add []string) []string {
	seen := make(map[string]bool, len(existing)+len(add))
	for _, id := range existing {
		seen[id] = true
	}
	fresh := []string{}
	for _, id := range add {
		if !seen[id] {
			seen[id] = true
			fresh = append(fresh, id)
		}
	}
	return fresh
}

func (a *App) handlePlaylistAdd(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		SongIDs []string `json:"songIds"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if !validIDs(in.SongIDs) || len(in.SongIDs) == 0 {
		writeError(w, http.StatusBadRequest, "bad-request")
		return
	}
	creds, info, _, ok := a.loadPlaylist(w, r)
	if !ok {
		return
	}
	own := strings.EqualFold(info.Owner, user)
	if !own && !info.Public {
		writeError(w, http.StatusForbidden, "not-owner")
		return
	}
	fresh := newPlaylistSongs(info.songIDs(), in.SongIDs)
	skipped := len(in.SongIDs) - len(fresh)
	if len(fresh) > 0 {
		q := url.Values{"playlistId": {info.ID}, "songIdToAdd": fresh}
		if _, err := a.nav.raw(r.Context(), "updatePlaylist.view", "", a.playlistWriter(info, user, creds), q); err != nil {
			writeNavError(w, "updatePlaylist.view", err)
			return
		}
		if !own {
			if err := a.store.AddPlaylistSongs(info.ID, user, fresh, time.Now()); err != nil {
				log.Printf("playlist adds: %v", err)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": info.ID, "added": len(fresh), "skipped": skipped})
}

func (a *App) handlePlaylistRemove(w http.ResponseWriter, r *http.Request, user string) {
	index, err := strconv.Atoi(r.PathValue("index"))
	songID := r.URL.Query().Get("songId")
	if err != nil || index < 0 || !validID(songID) {
		writeError(w, http.StatusBadRequest, "bad-request")
		return
	}
	creds, info, _, ok := a.loadPlaylist(w, r)
	if !ok {
		return
	}
	songs := info.songIDs()
	if index >= len(songs) || songs[index] != songID {
		writeError(w, http.StatusConflict, "changed")
		return
	}
	adds, err := a.store.PlaylistAdds(info.ID)
	if err != nil {
		log.Printf("playlist adds: %v", err)
		writeError(w, http.StatusInternalServerError, "internal")
		return
	}
	users, seqs := playlistAddedBy(info.Owner, songs, adds)
	if !strings.EqualFold(info.Owner, user) && (!info.Public || !strings.EqualFold(users[index], user)) {
		writeError(w, http.StatusForbidden, "not-owner")
		return
	}
	q := url.Values{"playlistId": {info.ID}, "songIndexToRemove": {strconv.Itoa(index)}}
	if _, err := a.nav.raw(r.Context(), "updatePlaylist.view", "", a.playlistWriter(info, user, creds), q); err != nil {
		writeNavError(w, "updatePlaylist.view", err)
		return
	}
	if seqs[index] != 0 {
		if err := a.store.DeletePlaylistAdd(seqs[index]); err != nil {
			log.Printf("playlist adds: %v", err)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": info.ID})
}

func (a *App) handlePlaylistReplace(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		SongIDs []string `json:"songIds"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if !validIDs(in.SongIDs) {
		writeError(w, http.StatusBadRequest, "bad-request")
		return
	}
	creds, info, ok := a.ownPlaylist(w, r, user)
	if !ok {
		return
	}
	q := url.Values{"playlistId": {info.ID}, "songIdToAdd": in.SongIDs}
	for i := 0; i < info.SongCount; i++ {
		q.Add("songIndexToRemove", strconv.Itoa(i))
	}
	if _, err := a.nav.raw(r.Context(), "updatePlaylist.view", "", creds, q); err != nil {
		writeNavError(w, "updatePlaylist.view", err)
		return
	}
	if err := a.store.PrunePlaylistAdds(info.ID, in.SongIDs); err != nil {
		log.Printf("playlist adds: %v", err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": info.ID})
}
