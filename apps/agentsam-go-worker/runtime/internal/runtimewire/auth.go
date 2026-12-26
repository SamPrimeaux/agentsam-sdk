package runtimewire

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type AuthConfig struct {
	Mode, TokenFile, TokenSHA256, SharedSecretFile, Issuer, Audience string
	ClockSkewSeconds                                                 int
	PairingVerifier                                                  func(string) bool
	Now                                                              func() time.Time
}

func readPrivateFile(path string) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("credential file must be absolute")
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil {
		return nil, e
	}
	if !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return nil, errors.New("credential file must be regular and owner-only")
	}
	b, e := io.ReadAll(io.LimitReader(f, 4097))
	if e != nil || len(b) > 4096 {
		return nil, errors.New("credential file is invalid")
	}
	return b, nil
}
func (c AuthConfig) VerifyFunc() (func(string) bool, error) {
	mode := c.Mode
	if mode == "" {
		mode = "pairing-token"
	}
	if c.ClockSkewSeconds < 0 || c.ClockSkewSeconds > 300 {
		return nil, errors.New("clock skew must be 0..300 seconds")
	}
	switch mode {
	case "pairing-token":
		if c.TokenFile != "" || c.TokenSHA256 != "" || c.SharedSecretFile != "" || c.Issuer != "" || c.Audience != "" {
			return nil, errors.New("explicit credential flags require a matching auth mode")
		}
		if c.PairingVerifier == nil {
			return nil, errors.New("pairing authority unavailable")
		}
		return c.PairingVerifier, nil
	case "capability-token":
		if (c.TokenFile == "") == (c.TokenSHA256 == "") || c.SharedSecretFile != "" || c.Issuer != "" || c.Audience != "" {
			return nil, errors.New("capability auth requires exactly one token file or SHA-256 verifier")
		}
		if c.TokenFile != "" {
			check := func(token string) bool {
				raw, e := readPrivateFile(c.TokenFile)
				if e != nil {
					return false
				}
				stored := strings.TrimSpace(string(raw))
				if len(stored) < 32 || len(token) < 32 {
					return false
				}
				a, b := sha256.Sum256([]byte(stored)), sha256.Sum256([]byte(token))
				return subtle.ConstantTimeCompare(a[:], b[:]) == 1
			}
			raw, e := readPrivateFile(c.TokenFile)
			if e != nil || len(strings.TrimSpace(string(raw))) < 32 {
				return nil, errors.New("capability token file must contain at least 32 characters")
			}
			return check, nil
		}
		expect, e := hex.DecodeString(c.TokenSHA256)
		if e != nil || len(expect) != sha256.Size {
			return nil, errors.New("invalid SHA-256 verifier")
		}
		return func(v string) bool {
			if len(v) < 32 {
				return false
			}
			h := sha256.Sum256([]byte(v))
			return subtle.ConstantTimeCompare(h[:], expect) == 1
		}, nil
	case "signed-bearer-token":
		if c.SharedSecretFile == "" || c.Issuer == "" || c.Audience == "" || c.TokenFile != "" || c.TokenSHA256 != "" {
			return nil, errors.New("signed bearer requires shared secret file, issuer and audience")
		}
		key, e := readPrivateFile(c.SharedSecretFile)
		if e != nil || len(key) < 32 {
			return nil, errors.New("shared secret must be an owner-only file containing at least 32 bytes")
		}
		now := c.Now
		if now == nil {
			now = time.Now
		}
		return func(token string) bool {
			key, e := readPrivateFile(c.SharedSecretFile)
			if e != nil || len(key) < 32 {
				return false
			}
			return verifySigned(token, key, c.Issuer, c.Audience, now(), int64(c.ClockSkewSeconds))
		}, nil
	default:
		return nil, fmt.Errorf("unknown WebSocket auth mode %q", mode)
	}
}
func verifySigned(token string, key []byte, issuer, audience string, now time.Time, skew int64) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || len(token) > 8192 {
		return false
	}
	decode := base64.RawURLEncoding.DecodeString
	header, e := decode(parts[0])
	if e != nil {
		return false
	}
	var h struct {
		Alg string `json:"alg"`
	}
	if json.Unmarshal(header, &h) != nil || h.Alg != "HS256" {
		return false
	}
	signature, e := decode(parts[2])
	if e != nil {
		return false
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(signature, mac.Sum(nil)) {
		return false
	}
	payload, e := decode(parts[1])
	if e != nil {
		return false
	}
	var p struct {
		Iss string          `json:"iss"`
		Aud json.RawMessage `json:"aud"`
		Exp int64           `json:"exp"`
		Nbf int64           `json:"nbf"`
		Iat int64           `json:"iat"`
	}
	if json.Unmarshal(payload, &p) != nil || p.Iss != issuer || p.Exp <= 0 || p.Exp <= now.Unix()-skew || p.Nbf > now.Unix()+skew || p.Iat > now.Unix()+skew {
		return false
	}
	var single string
	if json.Unmarshal(p.Aud, &single) == nil {
		return single == audience
	}
	var list []string
	if json.Unmarshal(p.Aud, &list) != nil {
		return false
	}
	for _, a := range list {
		if a == audience {
			return true
		}
	}
	return false
}
