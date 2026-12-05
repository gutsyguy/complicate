package main

import (
	"context"
	"fmt"
	"os"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// r2Config holds the settings needed to talk to a Cloudflare R2 bucket.
type r2Config struct {
	AccountID       string
	AccessKeyID     string
	SecretAccessKey string
	Bucket          string
}

// loadR2Config reads R2 settings from the environment and fails fast if any are missing.
func loadR2Config() (r2Config, error) {
	cfg := r2Config{
		AccountID:       os.Getenv("R2_ACCOUNT_ID"),
		AccessKeyID:     os.Getenv("R2_ACCESS_KEY_ID"),
		SecretAccessKey: os.Getenv("R2_SECRET_ACCESS_KEY"),
		Bucket:          os.Getenv("R2_BUCKET"),
	}
	required := map[string]string{
		"R2_ACCOUNT_ID":        cfg.AccountID,
		"R2_ACCESS_KEY_ID":     cfg.AccessKeyID,
		"R2_SECRET_ACCESS_KEY": cfg.SecretAccessKey,
		"R2_BUCKET":            cfg.Bucket,
	}
	for name, val := range required {
		if val == "" {
			return r2Config{}, fmt.Errorf("missing required env var %s", name)
		}
	}
	return cfg, nil
}

// newR2Client builds an S3 client pointed at the R2 endpoint for the account.
func newR2Client(ctx context.Context, rc r2Config) (*s3.Client, error) {
	cfg, err := config.LoadDefaultConfig(ctx,
		config.WithRegion("auto"),
		config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(
			rc.AccessKeyID, rc.SecretAccessKey, "")),
		config.WithRetryMaxAttempts(3), // retry transient R2 failures
	)
	if err != nil {
		return nil, fmt.Errorf("load aws config: %w", err)
	}
	return s3.NewFromConfig(cfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(fmt.Sprintf("https://%s.r2.cloudflarestorage.com", rc.AccountID))
	}), nil
}
