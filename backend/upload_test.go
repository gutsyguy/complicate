package main

import (
	"bytes"
	"context"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/gin-gonic/gin"
)

type fakePutter struct {
	err    error
	called bool
}

func (f *fakePutter) PutObject(_ context.Context, _ *s3.PutObjectInput, _ ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	f.called = true
	return &s3.PutObjectOutput{}, f.err
}

func doUpload(t *testing.T, p objectPutter, field string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/upload", uploadHandler(p, "test-bucket"))

	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	fw, err := w.CreateFormFile(field, "hello.txt")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := fw.Write(data); err != nil {
		t.Fatalf("write form file: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("close multipart writer: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/upload", &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

func TestUpload(t *testing.T) {
	tests := []struct {
		name   string
		field  string
		data   []byte
		putErr error
		want   int
	}{
		{"ok", "file", []byte("hello"), nil, http.StatusCreated},
		{"missing field", "other", []byte("hello"), nil, http.StatusBadRequest},
		{"too large", "file", make([]byte, maxUploadSize+1), nil, http.StatusRequestEntityTooLarge},
		{"r2 failure", "file", []byte("hello"), errors.New("boom"), http.StatusBadGateway},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := &fakePutter{err: tt.putErr}
			rec := doUpload(t, p, tt.field, tt.data)
			if rec.Code != tt.want {
				t.Fatalf("got %d, want %d (body: %s)", rec.Code, tt.want, rec.Body.String())
			}
		})
	}
}
