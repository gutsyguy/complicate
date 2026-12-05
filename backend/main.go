package main

import (
	"context"
	"errors"
	"io/fs"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
)

// localSecretsFile holds development-only credentials; it is gitignored.
const localSecretsFile = ".secrets.env"

func main() {
	// Load local secrets if present; in production, real env vars are used.
	if err := godotenv.Load(localSecretsFile); err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			// godotenv parse errors echo file contents, so never log err here.
			log.Fatalf("%s is unreadable or malformed (details suppressed to avoid leaking secrets)", localSecretsFile)
		}
		log.Printf("no %s found; using process environment", localSecretsFile)
	}

	r2Cfg, err := loadR2Config()
	if err != nil {
		log.Fatalf("r2 config: %v", err)
	}
	r2Client, err := newR2Client(context.Background(), r2Cfg)
	if err != nil {
		log.Fatalf("r2 client: %v", err)
	}

	// Initialize router with default Logger and Recovery middleware
	router := gin.Default()
	router.MaxMultipartMemory = 8 << 20 // larger parts spill to temp files

	// Define a GET endpoint
	router.GET("/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"message": "pong",
		})
	})

	router.POST("/upload", uploadHandler(r2Client, r2Cfg.Bucket))

	// Start server on port 8080 (default)
	if err := router.Run(); err != nil {
		log.Fatalf("server stopped: %v", err)
	}
}
