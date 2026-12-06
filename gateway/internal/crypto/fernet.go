// Package crypto provides Python-compatible Fernet symmetric decryption so
// the gateway can decrypt downstream credentials encrypted by the backend
// without storing plaintext secrets in Redis.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
)

const (
	fernetVersion   = 0x80
	minTokenDecoded = 1 + 8 + aes.BlockSize + aes.BlockSize + sha256.Size // 73 bytes
)

// Fernet decrypts tokens produced by Python cryptography.fernet.Fernet.
type Fernet struct {
	signingKey    []byte
	encryptionKey []byte
}

// NewFernet parses a 32-byte urlsafe-base64-encoded Fernet key.
func NewFernet(encodedKey string) (*Fernet, error) {
	if encodedKey == "" {
		return nil, errors.New("fernet key is empty")
	}
	raw, err := base64.URLEncoding.DecodeString(encodedKey)
	if err != nil {
		// Accept unpadded urlsafe base64 if provided.
		raw, err = base64.RawURLEncoding.DecodeString(encodedKey)
		if err != nil {
			return nil, fmt.Errorf("invalid fernet key base64: %w", err)
		}
	}
	if len(raw) != 32 {
		return nil, fmt.Errorf("invalid fernet key length %d: must be 32 bytes", len(raw))
	}
	signing := make([]byte, 16)
	enc := make([]byte, 16)
	copy(signing, raw[:16])
	copy(enc, raw[16:])
	return &Fernet{
		signingKey:    signing,
		encryptionKey: enc,
	}, nil
}

// Decrypt verifies the HMAC-SHA256 signature and decrypts a Fernet token.
// Matches backend crypto.decrypt semantics (no TTL expiry rejection).
func (f *Fernet) Decrypt(token string) (string, error) {
	if f == nil {
		return "", errors.New("fernet instance is nil")
	}
	raw, err := base64.URLEncoding.DecodeString(token)
	if err != nil {
		raw, err = base64.RawURLEncoding.DecodeString(token)
		if err != nil {
			return "", fmt.Errorf("invalid fernet token base64: %w", err)
		}
	}
	if len(raw) < minTokenDecoded {
		return "", errors.New("fernet token too short")
	}
	if raw[0] != fernetVersion {
		return "", fmt.Errorf("unsupported fernet version: 0x%02x", raw[0])
	}

	payloadEnd := len(raw) - sha256.Size
	mac := hmac.New(sha256.New, f.signingKey)
	mac.Write(raw[:payloadEnd])
	expectedMAC := mac.Sum(nil)
	if !hmac.Equal(raw[payloadEnd:], expectedMAC) {
		return "", errors.New("fernet HMAC verification failed")
	}

	iv := raw[9 : 9+aes.BlockSize]
	ciphertext := raw[9+aes.BlockSize : payloadEnd]
	if len(ciphertext) == 0 || len(ciphertext)%aes.BlockSize != 0 {
		return "", errors.New("fernet ciphertext not aligned to AES block size")
	}

	block, err := aes.NewCipher(f.encryptionKey)
	if err != nil {
		return "", fmt.Errorf("creating AES cipher: %w", err)
	}
	plaintext := make([]byte, len(ciphertext))
	cipher.NewCBCDecrypter(block, iv).CryptBlocks(plaintext, ciphertext)

	unpadded, err := pkcs7Unpad(plaintext, aes.BlockSize)
	if err != nil {
		return "", fmt.Errorf("fernet invalid padding: %w", err)
	}
	return string(unpadded), nil
}

func pkcs7Unpad(data []byte, blockSize int) ([]byte, error) {
	if len(data) == 0 || len(data)%blockSize != 0 {
		return nil, errors.New("invalid padded data length")
	}
	padLen := int(data[len(data)-1])
	if padLen == 0 || padLen > blockSize || padLen > len(data) {
		return nil, errors.New("invalid PKCS7 padding byte")
	}
	for i := len(data) - padLen; i < len(data); i++ {
		if int(data[i]) != padLen {
			return nil, errors.New("corrupt PKCS7 padding")
		}
	}
	return data[:len(data)-padLen], nil
}
