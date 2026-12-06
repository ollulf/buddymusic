package main

import (
	"bytes"
	"context"
	pngenc "image/png"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestUploadCoverJPGAccepted(t *testing.T) {
	needFFmpeg(t)
	a := newTestApp(t)
	one := makeAudio(t, "a.flac", false, "title", "Intro", "artist", "Test Band", "album", "Jay", "track", "1")
	cover := jpeg(t)
	rec, _ := postUpload(t, a, login(t, a), formPart{"cover", "Front.JPG", cover}, formPart{"file", "a.flac", one})
	if rec.Code != http.StatusCreated {
		t.Fatalf("upload: %d %s", rec.Code, rec.Body)
	}
	got, err := os.ReadFile(filepath.Join(a.cfg.LibraryDir(), "max/Test Band/Jay/cover.jpg"))
	if err != nil || !bytes.Equal(got, cover) {
		t.Fatalf("cover not written: %v", err)
	}
}

func TestReplaceCoverConvertsWebPNamedJPG(t *testing.T) {
	needFFmpeg(t)
	src := filepath.Join(t.TempDir(), "in.png")
	var buf bytes.Buffer
	if err := pngenc.Encode(&buf, testImage(64, 64)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(src, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	webp := filepath.Join(t.TempDir(), "cover.jpg")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-nostdin", "-i", src, "-c:v", "libwebp", "-f", "webp", "-y", webp).CombinedOutput(); err != nil {
		t.Skipf("ffmpeg cannot encode webp: %v %s", err, out)
	}
	data, err := os.ReadFile(webp)
	if err != nil {
		t.Fatal(err)
	}
	if sniffImage(data) != "" || !acceptedImage(data) {
		t.Fatal("webp should be accepted only through conversion")
	}
	dir := t.TempDir()
	if err := replaceCover(context.Background(), dir, data); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dir, "cover.jpg"))
	if err != nil || sniffImage(got) != ".jpg" {
		t.Fatalf("converted cover missing or not jpeg: %v", err)
	}
}

func TestAcceptedImageRejectsRandomBytes(t *testing.T) {
	for _, b := range [][]byte{[]byte("hello world, not an image"), []byte("RIFF\x00\x00\x00\x00WAVEfmt "), {0, 1, 2, 3}} {
		if acceptedImage(b) {
			t.Fatalf("accepted %q", b)
		}
	}
}
