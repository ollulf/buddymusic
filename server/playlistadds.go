package main

import (
	"strings"
	"time"
)

const playlistAddsSchema = `
CREATE TABLE IF NOT EXISTS playlist_adds (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	playlist_id TEXT NOT NULL,
	song_id TEXT NOT NULL,
	user TEXT NOT NULL,
	added_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS playlist_adds_pl ON playlist_adds(playlist_id, seq);`

type playlistAdd struct {
	Seq  int64
	Song string
	User string
}

func (s *Store) AddPlaylistSongs(playlist, user string, songs []string, now time.Time) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, song := range songs {
		if _, err := tx.Exec(`INSERT INTO playlist_adds (playlist_id, song_id, user, added_at) VALUES (?, ?, ?, ?)`, playlist, song, strings.ToLower(user), now.Unix()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) PlaylistAdds(playlist string) ([]playlistAdd, error) {
	rows, err := s.db.Query(`SELECT seq, song_id, user FROM playlist_adds WHERE playlist_id = ? ORDER BY seq`, playlist)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []playlistAdd
	for rows.Next() {
		var p playlistAdd
		if err := rows.Scan(&p.Seq, &p.Song, &p.User); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) DeletePlaylistAdd(seq int64) error {
	_, err := s.db.Exec(`DELETE FROM playlist_adds WHERE seq = ?`, seq)
	return err
}

func (s *Store) DeletePlaylistAdds(playlist string) error {
	_, err := s.db.Exec(`DELETE FROM playlist_adds WHERE playlist_id = ?`, playlist)
	return err
}

func (s *Store) PrunePlaylistAdds(playlist string, songs []string) error {
	adds, err := s.PlaylistAdds(playlist)
	if err != nil {
		return err
	}
	left := map[string]int{}
	for _, song := range songs {
		left[song]++
	}
	for _, p := range adds {
		if left[p.Song] > 0 {
			left[p.Song]--
			continue
		}
		if err := s.DeletePlaylistAdd(p.Seq); err != nil {
			return err
		}
	}
	return nil
}

func playlistAddedBy(owner string, songs []string, adds []playlistAdd) ([]string, []int64) {
	bySong := map[string][]playlistAdd{}
	for _, p := range adds {
		bySong[p.Song] = append(bySong[p.Song], p)
	}
	total := map[string]int{}
	for _, song := range songs {
		total[song]++
	}
	users := make([]string, len(songs))
	seqs := make([]int64, len(songs))
	seen := map[string]int{}
	for i, song := range songs {
		k := seen[song]
		seen[song]++
		rows := bySong[song]
		if len(rows) > total[song] {
			rows = rows[:total[song]]
		}
		if j := k - (total[song] - len(rows)); j >= 0 {
			users[i], seqs[i] = rows[j].User, rows[j].Seq
		} else {
			users[i] = strings.ToLower(owner)
		}
	}
	return users, seqs
}
