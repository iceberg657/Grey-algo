package security

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	// Version 2 stores strictly non-sensitive session metadata (zero passwords, zero raw logins)
	// for on-demand restart notice reporting. Legacy v1 records containing recovery passwords
	// are discarded and purged when encountered.
	stateFormatVersion = 2
	stateAlgName       = "AES-256-GCM"
	stateHKDFSalt      = "greyalpha-mt5-session-state-salt-v1"
	stateHKDFInfo      = "greyalpha:mt5:session-metadata:aes-256-gcm:v2"
	stateAAD           = "greyalpha:mt5:session-metadata:v2"
	MinStateKeyLen     = 24
)

var (
	ErrStateStoreUnconfigured = errors.New("mt5-state: persistent encryption key is not configured (fail-closed)")
	ErrStateDecryptFailed     = errors.New("mt5-state: failed to decrypt or authenticate session metadata")
)

// SessionMetadataRecord stores strictly non-sensitive metadata for post-restart disconnect reporting.
// Broker passwords and full account logins are NEVER persisted to disk.
type SessionMetadataRecord struct {
	SessionID        string    `json:"sessionId"`
	OwnerUID         string    `json:"ownerUid"`
	Server           string    `json:"server"`
	LoginMasked      string    `json:"loginMasked"`
	Status           string    `json:"status"` // "connected" | "disconnected"
	DisconnectReason string    `json:"disconnectReason,omitempty"`
	LastHeartbeatAt  time.Time `json:"lastHeartbeatAt"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

// String implements fmt.Stringer without ever leaking sensitive identifiers.
func (r SessionMetadataRecord) String() string {
	return fmt.Sprintf("SessionMetadataRecord{sessionId=%s, ownerUid=%s, server=%s, login=%s, status=%s}",
		r.SessionID, r.OwnerUID, r.Server, r.LoginMasked, r.Status)
}

type encryptedEnvelope struct {
	Version       int    `json:"version"`
	Alg           string `json:"alg"`
	NonceB64      string `json:"nonceB64"`
	CiphertextB64 string `json:"ciphertextB64"`
	UpdatedAt     string `json:"updatedAt"`
}

// EncryptedSessionStore provides thread-safe AES-256-GCM metadata storage with 0600 atomic writes.
// Zero broker credentials are accepted or written by this store.
type EncryptedSessionStore struct {
	mu       sync.Mutex
	filePath string
	key      []byte
}

// DeriveAES256Key derives a 32-byte key from a caller secret using HKDF-SHA256 (RFC 5869).
func DeriveAES256Key(passphrase string) ([]byte, error) {
	trimmed := strings.TrimSpace(passphrase)
	if len(trimmed) < MinStateKeyLen {
		return nil, fmt.Errorf("%w: key length must be at least %d characters", ErrStateStoreUnconfigured, MinStateKeyLen)
	}

	// HKDF-Extract: PRK = HMAC-SHA256(salt, IKM)
	extractMAC := hmac.New(sha256.New, []byte(stateHKDFSalt))
	_, _ = extractMAC.Write([]byte(trimmed))
	prk := extractMAC.Sum(nil)

	// HKDF-Expand (32 bytes = single SHA-256 block): T(1) = HMAC-SHA256(PRK, info || 0x01)
	expandMAC := hmac.New(sha256.New, prk)
	_, _ = expandMAC.Write([]byte(stateHKDFInfo))
	_, _ = expandMAC.Write([]byte{0x01})
	okm := expandMAC.Sum(nil)
	for i := range prk {
		prk[i] = 0
	}
	return okm[:32], nil
}

// NewEncryptedSessionStore initializes an AES-256-GCM metadata store at filePath.
// Fails closed if passphrase is missing or shorter than MinStateKeyLen.
func NewEncryptedSessionStore(filePath string, passphrase string) (*EncryptedSessionStore, error) {
	if strings.TrimSpace(filePath) == "" {
		return nil, errors.New("mt5-state: filePath is required")
	}
	key, err := DeriveAES256Key(passphrase)
	if err != nil {
		return nil, err
	}
	return &EncryptedSessionStore{
		filePath: filepath.Clean(filePath),
		key:      key,
	}, nil
}

// FilePath returns the backing encrypted metadata file path.
func (s *EncryptedSessionStore) FilePath() string {
	return s.filePath
}

// EncryptRecords serializes and encrypts non-sensitive session metadata using AES-256-GCM.
func (s *EncryptedSessionStore) EncryptRecords(records []SessionMetadataRecord) ([]byte, error) {
	if s == nil || len(s.key) != 32 {
		return nil, ErrStateStoreUnconfigured
	}
	plaintext, err := json.Marshal(records)
	if err != nil {
		return nil, fmt.Errorf("mt5-state: marshal plaintext failed: %w", err)
	}
	defer func() {
		for i := range plaintext {
			plaintext[i] = 0
		}
	}()

	block, err := aes.NewCipher(s.key)
	if err != nil {
		return nil, fmt.Errorf("mt5-state: cipher init failed: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("mt5-state: gcm init failed: %w", err)
	}

	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("mt5-state: nonce generation failed: %w", err)
	}

	ct := gcm.Seal(nil, nonce, plaintext, []byte(stateAAD))
	env := encryptedEnvelope{
		Version:       stateFormatVersion,
		Alg:           stateAlgName,
		NonceB64:      base64.StdEncoding.EncodeToString(nonce),
		CiphertextB64: base64.StdEncoding.EncodeToString(ct),
		UpdatedAt:     time.Now().UTC().Format(time.RFC3339),
	}
	return json.MarshalIndent(env, "", "  ")
}

// DecryptRecords verifies and decrypts an AES-256-GCM metadata envelope. Fails closed on tampering or wrong key.
func (s *EncryptedSessionStore) DecryptRecords(blob []byte) ([]SessionMetadataRecord, error) {
	if s == nil || len(s.key) != 32 {
		return nil, ErrStateStoreUnconfigured
	}
	var env encryptedEnvelope
	if err := json.Unmarshal(blob, &env); err != nil {
		return nil, fmt.Errorf("%w: malformed envelope", ErrStateDecryptFailed)
	}
	if env.Version == 1 {
		// Legacy Stage 3 v1 file stored desired auto-recovery credentials; discard without decrypting/using passwords.
		return []SessionMetadataRecord{}, nil
	}
	if env.Version != stateFormatVersion || env.Alg != stateAlgName {
		return nil, fmt.Errorf("%w: unsupported algorithm or version", ErrStateDecryptFailed)
	}
	nonce, err := base64.StdEncoding.DecodeString(env.NonceB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid nonce encoding", ErrStateDecryptFailed)
	}
	ct, err := base64.StdEncoding.DecodeString(env.CiphertextB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid ciphertext encoding", ErrStateDecryptFailed)
	}

	block, err := aes.NewCipher(s.key)
	if err != nil {
		return nil, fmt.Errorf("%w: cipher init error", ErrStateDecryptFailed)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("%w: gcm init error", ErrStateDecryptFailed)
	}
	if len(nonce) != gcm.NonceSize() {
		return nil, fmt.Errorf("%w: invalid nonce length", ErrStateDecryptFailed)
	}

	plaintext, err := gcm.Open(nil, nonce, ct, []byte(stateAAD))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrStateDecryptFailed, err)
	}
	defer func() {
		for i := range plaintext {
			plaintext[i] = 0
		}
	}()

	var records []SessionMetadataRecord
	if err := json.Unmarshal(plaintext, &records); err != nil {
		return nil, fmt.Errorf("%w: corrupt inner metadata JSON", ErrStateDecryptFailed)
	}
	return records, nil
}

// LoadAll reads and decrypts non-sensitive session metadata records from disk.
func (s *EncryptedSessionStore) LoadAll() ([]SessionMetadataRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadAllLocked()
}

func (s *EncryptedSessionStore) loadAllLocked() ([]SessionMetadataRecord, error) {
	blob, err := os.ReadFile(s.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []SessionMetadataRecord{}, nil
		}
		return nil, fmt.Errorf("mt5-state: read failed: %w", err)
	}
	if len(blob) == 0 {
		return []SessionMetadataRecord{}, nil
	}
	return s.DecryptRecords(blob)
}

// Upsert inserts or updates a non-sensitive metadata record atomically using 0600 temp-file + rename.
func (s *EncryptedSessionStore) Upsert(rec SessionMetadataRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	records, err := s.loadAllLocked()
	if err != nil {
		return err
	}
	replaced := false
	for i := range records {
		if records[i].SessionID == rec.SessionID ||
			(records[i].OwnerUID == rec.OwnerUID &&
				strings.EqualFold(records[i].Server, rec.Server) &&
				records[i].LoginMasked == rec.LoginMasked) {
			records[i] = rec
			replaced = true
			break
		}
	}
	if !replaced {
		records = append(records, rec)
	}
	return s.saveAllLocked(records)
}

// Remove deletes a metadata record owned by ownerUID.
func (s *EncryptedSessionStore) Remove(ownerUID, sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	records, err := s.loadAllLocked()
	if err != nil {
		return err
	}
	filtered := make([]SessionMetadataRecord, 0, len(records))
	changed := false
	for _, r := range records {
		if r.SessionID == sessionID && r.OwnerUID == ownerUID {
			changed = true
			continue
		}
		filtered = append(filtered, r)
	}
	if !changed {
		return nil
	}
	return s.saveAllLocked(filtered)
}

// SaveAll encrypts and atomically persists the full metadata list.
func (s *EncryptedSessionStore) SaveAll(records []SessionMetadataRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveAllLocked(records)
}

func (s *EncryptedSessionStore) saveAllLocked(records []SessionMetadataRecord) error {
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return fmt.Errorf("mt5-state: failed to create state dir: %w", err)
	}

	blob, err := s.EncryptRecords(records)
	if err != nil {
		return err
	}

	tmp, err := os.CreateTemp(dir, ".mt5-state-*.tmp")
	if err != nil {
		return fmt.Errorf("mt5-state: failed to create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("mt5-state: failed to chmod temp file: %w", err)
	}
	if _, err := tmp.Write(blob); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("mt5-state: failed to write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("mt5-state: failed to sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("mt5-state: failed to close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		return fmt.Errorf("mt5-state: atomic rename failed: %w", err)
	}
	cleanupTmp = false
	return nil
}

// MaskLogin masks all but the last 3 digits of an MT5 login for safe logging and metadata.
func MaskLogin(login uint64) string {
	s := fmt.Sprintf("%d", login)
	if len(s) <= 3 {
		return "***"
	}
	return strings.Repeat("*", len(s)-3) + s[len(s)-3:]
}
