package main

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const (
	maxUploadSize = 10 << 20 // 10 MB
	uploadTimeout = 30 * time.Second
)

// objectPutter is the subset of *s3.Client the handler needs (eases testing).
type objectPutter interface {
	PutObject(ctx context.Context, in *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error)
}

// uploadHandler accepts a multipart form with a "file" field and stores it in R2.
func uploadHandler(client objectPutter, bucket string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxUploadSize)

		fh, err := c.FormFile("file")
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "file exceeds 10MB limit"})
				return
			}
			c.JSON(http.StatusBadRequest, gin.H{"error": "missing 'file' form field"})
			return
		}

		f, err := fh.Open()
		if err != nil {
			log.Printf("upload: open form file: %v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "cannot read file"})
			return
		}
		defer f.Close()

		// Sniff the real content type instead of trusting the client header.
		head := make([]byte, 512)
		n, err := io.ReadFull(f, head)
		if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
			log.Printf("upload: read header: %v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "cannot read file"})
			return
		}
		contentType := http.DetectContentType(head[:n])
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			log.Printf("upload: seek: %v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "cannot read file"})
			return
		}

		// Random key: no overwrites, no path traversal via user-supplied names.
		key := uuid.NewString() + strings.ToLower(filepath.Ext(filepath.Base(fh.Filename)))

		ctx, cancel := context.WithTimeout(c.Request.Context(), uploadTimeout)
		defer cancel()

		_, err = client.PutObject(ctx, &s3.PutObjectInput{
			Bucket:        aws.String(bucket),
			Key:           aws.String(key),
			Body:          f,
			ContentType:   aws.String(contentType),
			ContentLength: aws.Int64(fh.Size),
		})
		if err != nil {
			log.Printf("upload: r2 put %s: %v", key, err)
			c.JSON(http.StatusBadGateway, gin.H{"error": "upload to storage failed"})
			return
		}

		c.JSON(http.StatusCreated, gin.H{
			"key":         key,
			"size":        fh.Size,
			"contentType": contentType,
		})
	}
}
