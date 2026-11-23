package main

import (
	"database/sql"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	friendOnlineGap = 5 * time.Minute
	friendRecentGap = 7 * 24 * time.Hour
	maxRealName     = 40
)

var errBadName = errors.New("bad-name")

const friendsSchema = `
CREATE TABLE IF NOT EXISTS user_prefs (
	user TEXT PRIMARY KEY,
	share_listening INTEGER NOT NULL DEFAULT 1,
	name TEXT
);`

type Friend struct {
	User       string `json:"user"`
	Name       string `json:"name,omitempty"`
	Online     bool   `json:"online"`
	LastSeen   int64  `json:"lastSeen"`
	State      string `json:"state"`
	Title      string `json:"title,omitempty"`
	Artist     string `json:"artist,omitempty"`
	LastTitle  string `json:"lastTitle,omitempty"`
	LastArtist string `json:"lastArtist,omitempty"`
	LastAt     int64  `json:"lastAt,omitempty"`
	Avatar     int64  `json:"avatar"`
}

func (s *Store) Friends(self string, now time.Time) ([]Friend, error) {
	out := []Friend{}
	rows, err := s.db.Query(`SELECT s.user, s.last_seen, COALESCE(a.updated_at, 0), COALESCE(up.name, '')
FROM user_seen s LEFT JOIN avatars a ON a.user = s.user
LEFT JOIN user_prefs up ON up.user = s.user
WHERE s.user != ? AND s.last_seen >= ?`, self, now.Add(-friendRecentGap).Unix())
	if err := scanEach(rows, err, func(r *sql.Rows) error {
		var f Friend
		if err := r.Scan(&f.User, &f.LastSeen, &f.Avatar, &f.Name); err != nil {
			return err
		}
		f.Online = f.LastSeen >= now.Add(-friendOnlineGap).Unix()
		f.State = "idle"
		out = append(out, f)
		return nil
	}); err != nil {
		return nil, err
	}
	idx := map[string]int{}
	for i, f := range out {
		idx[f.User] = i
	}
	done := map[string]bool{}
	rows, err = s.db.Query(`SELECT user, title, artist, playing, updated_at FROM play_events WHERE user != ? AND updated_at >= ? ORDER BY updated_at DESC`,
		self, now.Add(-nowPlayingGap).Unix())
	if err := scanEach(rows, err, func(r *sql.Rows) error {
		var u, title, artist string
		var playing bool
		var at int64
		if err := r.Scan(&u, &title, &artist, &playing, &at); err != nil {
			return err
		}
		i, ok := idx[u]
		if !ok || done[u] {
			return nil
		}
		done[u] = true
		if at > out[i].LastSeen {
			out[i].LastSeen = at
		}
		out[i].Online = true
		if title == "" {
			return nil
		}
		out[i].Title, out[i].Artist = title, artist
		out[i].State = "paused"
		if playing {
			out[i].State = "playing"
		}
		return nil
	}); err != nil {
		return nil, err
	}
	rows, err = s.db.Query(`SELECT p.user, p.title, p.artist, p.updated_at FROM play_events p
JOIN (SELECT user, MAX(updated_at) AS m FROM play_events
	WHERE user != ? AND updated_at >= ? AND title != '' GROUP BY user) x
	ON x.user = p.user AND x.m = p.updated_at
LEFT JOIN user_prefs up ON up.user = p.user
WHERE p.title != '' AND COALESCE(up.share_listening, 1) = 1`,
		self, now.Add(-friendRecentGap).Unix())
	if err := scanEach(rows, err, func(r *sql.Rows) error {
		var u, title, artist string
		var at int64
		if err := r.Scan(&u, &title, &artist, &at); err != nil {
			return err
		}
		i, ok := idx[u]
		if !ok || out[i].Online || out[i].LastAt != 0 {
			return nil
		}
		out[i].LastTitle, out[i].LastArtist, out[i].LastAt = title, artist, at
		return nil
	}); err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Online != out[j].Online {
			return out[i].Online
		}
		if out[i].LastSeen != out[j].LastSeen {
			return out[i].LastSeen > out[j].LastSeen
		}
		return out[i].User < out[j].User
	})
	return out, nil
}

func (a *App) handleFriends(w http.ResponseWriter, r *http.Request, user string) {
	list, err := a.store.Friends(user, time.Now())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "store")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"friends": list})
}

func (a *App) handleFriendAvatar(w http.ResponseWriter, r *http.Request, user string) {
	a.handleGetAvatar(w, r, r.PathValue("user"))
}

func migrateUserPrefs(db *sql.DB) error {
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('user_prefs') WHERE name = 'name'`).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	_, err := db.Exec(`ALTER TABLE user_prefs ADD COLUMN name TEXT`)
	return err
}

func cleanRealName(s string) (string, error) {
	s = strings.Join(strings.Fields(s), " ")
	if !utf8.ValidString(s) || utf8.RuneCountInString(s) > maxRealName {
		return "", errBadName
	}
	for _, c := range s {
		if unicode.IsControl(c) {
			return "", errBadName
		}
	}
	return s, nil
}

func (s *Store) RealName(user string) string {
	var name sql.NullString
	s.db.QueryRow(`SELECT name FROM user_prefs WHERE user = ?`, user).Scan(&name)
	return name.String
}

func (s *Store) SetRealName(user, name string) error {
	var v any
	if name != "" {
		v = name
	}
	_, err := s.db.Exec(`INSERT INTO user_prefs (user, name) VALUES (?, ?)
ON CONFLICT(user) DO UPDATE SET name = excluded.name`, user, v)
	return err
}

func (a *App) handlePutName(w http.ResponseWriter, r *http.Request, user string) {
	var body struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	name, err := cleanRealName(body.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad-name")
		return
	}
	if err := a.store.SetRealName(user, name); err != nil {
		writeError(w, http.StatusInternalServerError, "store")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name})
}
