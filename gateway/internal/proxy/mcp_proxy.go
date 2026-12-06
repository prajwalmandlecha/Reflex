// Package proxy implements an in-flight MCP Security Interceptor & Proxy with multi-server routing,
// Agent Profile/ABAC tool whitelisting, dynamic constraints/caps, OpenAPI-to-MCP virtualization,
// high-precision per-stage latency metrics, and Redis pub/sub event publishing.
//
// The package is split across several files:
//   - mcp_proxy.go   – struct, constructor, ServeHTTP dispatch, connection/target loading
//   - governance.go   – governCall pipeline, spend scopes, rollback, recordOutcome telemetry
//   - handlers.go     – handleOpenAPIRequest, aggregated tools/list, resources/list, prompts/list
//   - downstream.go   – proxyToTarget, doProxyRequest, session management, tool fetching
//   - helpers.go      – JSON-RPC response helpers, identity, auth injection, redaction, utilities
package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/agp/gateway/internal/audit"
	"github.com/agp/gateway/internal/authn"
	"github.com/agp/gateway/internal/authz"
	"github.com/agp/gateway/internal/configcache"
	"github.com/agp/gateway/internal/constraints"
	"github.com/agp/gateway/internal/crypto"
	"github.com/agp/gateway/internal/killswitch"
	"github.com/agp/gateway/internal/spend"
	"github.com/getkin/kin-openapi/openapi3"
	"github.com/redis/go-redis/v9"
)

// OpenAPISpecTarget pairs a parsed OpenAPI document with its base URL for
// REST-to-MCP translation.
type OpenAPISpecTarget struct {
	BaseURL string
	Doc     *openapi3.T
}

// GovernanceTimings records per-stage latency (in milliseconds) for a single
// governance pipeline execution.
type GovernanceTimings struct {
	KillswitchMs    float64
	ConstraintMs    float64
	PolicyMs        float64
	SpendCheckMs    float64
	GovernanceTotal float64
}

// GovernanceEvent is the payload published to Redis pub/sub for real-time
// frontend streaming.
type GovernanceEvent struct {
	Type         string             `json:"type"`
	AgentID      string             `json:"agent_id"`
	AgentClassID string             `json:"agent_class_id"`
	Tool         string             `json:"tool"`
	Decision     string             `json:"decision"`
	DenyStage    string             `json:"deny_stage"`
	DenyRule     string             `json:"deny_rule,omitempty"`
	DenyRef      string             `json:"deny_ref,omitempty"`
	Reason       string             `json:"reason"`
	ResponseData any                `json:"response_data,omitempty"`
	Latency      map[string]float64 `json:"latency"`
	Timestamp    string             `json:"timestamp"`
}

// callKind distinguishes what sort of MCP action is being governed, so the
// pipeline can skip money-field enforcement for actions that don't move money.
type callKind string

const (
	callKindTool     callKind = "tool"
	callKindResource callKind = "resource"
	callKindPrompt   callKind = "prompt"
)

type ctxKey string

const agentIDCtxKey ctxKey = "agent_id"

func withAgentID(ctx context.Context, agentID string) context.Context {
	return context.WithValue(ctx, agentIDCtxKey, agentID)
}

func agentIDFromCtx(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	v, _ := ctx.Value(agentIDCtxKey).(string)
	return v
}

func isBlockedRemoteIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	allowPrivate := os.Getenv("AGP_ENV") == "dev" || os.Getenv("ALLOW_PRIVATE_DOWNSTREAM") == "true"
	if !allowPrivate && (ip.IsLoopback() || ip.IsPrivate()) {
		return true
	}
	return false
}

// MCPProxy is the core gateway component: an HTTP handler that intercepts MCP
// JSON-RPC requests, runs them through the governance pipeline, and proxies
// allowed calls to downstream MCP or REST servers.
type MCPProxy struct {
	targets            map[string]string // populated exclusively from Redis agp:connections
	targetsMux         sync.RWMutex
	openAPITargets     map[string]*OpenAPISpecTarget
	openAPIMux         sync.RWMutex
	connAuth           map[string]*downstreamAuth // connection_id → downstream creds
	connAuthMux        sync.RWMutex
	sensitiveConns     map[string]bool // connection_id → sensitive_response flag
	sensitiveConnsMux  sync.RWMutex
	toolRouting        map[string]toolRouteEntry // tool_name → {connection_id, sensitive}
	toolRoutingMux     sync.RWMutex
	promptRouting      map[string]string // prompt_name → service/connection_id
	promptRoutingMux   sync.RWMutex
	resourceRouting    map[string]string // resource_uri → service/connection_id
	resourceRoutingMux sync.RWMutex
	ks                 *killswitch.Switch
	policyEngine       *authz.Engine
	spendLimiter       *spend.Limiter
	constraintCheck    *constraints.Checker
	configCache        *configcache.ConfigCache
	auditor            *audit.Logger
	jwtMgr             *authn.JWTManager
	fernet             *crypto.Fernet
	rdb                *redis.Client
	logger             *slog.Logger
	client             *http.Client
}

// SetFernet configures the Fernet cipher used to decrypt encrypted downstream
// credentials stored in Redis.
func (p *MCPProxy) SetFernet(f *crypto.Fernet) {
	p.fernet = f
}

// NewMCPProxy creates a governance-enforcing MCP proxy with the given
// dependencies.
func NewMCPProxy(
	targets map[string]string,
	ks *killswitch.Switch,
	policyEngine *authz.Engine,
	spendLimiter *spend.Limiter,
	constraintCheck *constraints.Checker,
	configCache *configcache.ConfigCache,
	auditor *audit.Logger,
	jwtMgr *authn.JWTManager,
	rdb *redis.Client,
	logger *slog.Logger,
) *MCPProxy {
	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 30 * time.Second,
		Control: func(network, address string, c syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return err
			}
			if ip := net.ParseIP(host); isBlockedRemoteIP(ip) {
				return fmt.Errorf("blocked downstream IP: %s", host)
			}
			return nil
		},
	}
	return &MCPProxy{
		targets:         targets,
		openAPITargets:  make(map[string]*OpenAPISpecTarget),
		connAuth:        make(map[string]*downstreamAuth),
		sensitiveConns:  make(map[string]bool),
		toolRouting:     make(map[string]toolRouteEntry),
		promptRouting:   make(map[string]string),
		resourceRouting: make(map[string]string),
		ks:              ks,
		policyEngine:    policyEngine,
		spendLimiter:    spendLimiter,
		constraintCheck: constraintCheck,
		configCache:     configCache,
		auditor:         auditor,
		jwtMgr:          jwtMgr,
		rdb:             rdb,
		logger:          logger,
		// Upstream client. Pools connections per upstream and blocks SSRF IPs
		// and HTTP redirects across downstream calls.
		client: &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
			Transport: &http.Transport{
				Proxy:                 http.ProxyFromEnvironment,
				DialContext:           dialer.DialContext,
				ForceAttemptHTTP2:     true,
				MaxIdleConns:          200,
				MaxIdleConnsPerHost:   64,
				IdleConnTimeout:       90 * time.Second,
				TLSHandshakeTimeout:   5 * time.Second,
				ExpectContinueTimeout: 1 * time.Second,
			},
		},
	}
}

// connectionEntry mirrors a single bank_connections row as cached in Redis
// under agp:connections by the backend.
type connectionEntry struct {
	ID                string            `json:"id"`
	Name              string            `json:"name"`
	SourceType        string            `json:"source_type"`
	MCPURL            string            `json:"mcp_url"`
	BaseURL           string            `json:"base_url"`
	OpenAPISpec       string            `json:"openapi_spec"`
	DownstreamAuth    *downstreamAuth   `json:"downstream_auth"`
	CustomHeaders     map[string]string `json:"custom_headers"`
	SensitiveResponse bool              `json:"sensitive_response"`
}

// downstreamAuth carries a connection's downstream credentials (Fernet-encrypted
// in Redis and decrypted into Secret in gateway process memory) and optional
// static custom headers.
type downstreamAuth struct {
	Type            string            `json:"type"` // bearer | api_key | basic | header
	EncryptedSecret string            `json:"encrypted_secret,omitempty"`
	Secret          string            `json:"secret,omitempty"`
	CustomHeaders   map[string]string `json:"custom_headers,omitempty"`
}

// --- Connection / Target Loading ---

// LoadOpenAPISpecs reads the bank-connection cache from Redis and registers an
// OpenAPI virtual target for every connection of source_type "openapi" that has
// a spec. It replaces the entire OpenAPI target set atomically. Called once at
// startup and again whenever a connection/openapi config-update arrives (G7).
func (p *MCPProxy) LoadOpenAPISpecs(ctx context.Context) {
	if p.rdb == nil {
		return
	}
	raw, err := p.rdb.Get(ctx, "agp:connections").Result()
	if err != nil || raw == "" {
		return
	}
	var mapping map[string]connectionEntry
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		p.logger.Warn("failed to parse agp:connections for openapi specs", "error", err)
		return
	}

	newTargets := make(map[string]*OpenAPISpecTarget)
	for id, conn := range mapping {
		if conn.SourceType != "openapi" || conn.OpenAPISpec == "" {
			continue
		}
		doc, err := loadSpec([]byte(conn.OpenAPISpec))
		if err != nil {
			p.logger.Warn("skipping unparsable openapi spec", "connection", id, "error", err)
			continue
		}
		baseURL := conn.BaseURL
		if baseURL == "" {
			p.logger.Warn("skipping openapi connection with empty base_url", "connection", id)
			continue
		}
		newTargets[id] = &OpenAPISpecTarget{BaseURL: baseURL, Doc: doc}
	}

	p.openAPIMux.Lock()
	p.openAPITargets = newTargets
	p.openAPIMux.Unlock()
	p.logger.Info("loaded openapi virtual targets", "count", len(newTargets))
}

// loadSpec wraps adapter.LoadSpec so the proxy doesn't import the adapter
// package directly in the main file (the adapter is only needed for spec
// parsing and REST translation, which live in handlers.go).
func loadSpec(data []byte) (*openapi3.T, error) {
	loader := openapi3.NewLoader()
	return loader.LoadFromData(data)
}

// LoadConnectionAuth is the exported entrypoint for initial load at startup.
func (p *MCPProxy) LoadConnectionAuth(ctx context.Context) {
	p.loadConnectionAuth(ctx)
}

func (p *MCPProxy) buildConnectionMaps(mapping map[string]connectionEntry) (map[string]*downstreamAuth, map[string]bool) {
	newAuth := make(map[string]*downstreamAuth)
	newSens := make(map[string]bool)
	for id, conn := range mapping {
		var entry *downstreamAuth
		if conn.DownstreamAuth != nil {
			var resolvedSecret string
			if conn.DownstreamAuth.EncryptedSecret != "" {
				if p.fernet == nil {
					p.logger.Error("FERNET_KEY not configured, cannot decrypt downstream credentials", "connection", id)
				} else if dec, err := p.fernet.Decrypt(conn.DownstreamAuth.EncryptedSecret); err != nil {
					p.logger.Error("failed to decrypt downstream credentials", "connection", id, "error", err)
				} else {
					resolvedSecret = dec
				}
			} else if conn.DownstreamAuth.Secret != "" {
				// Backwards compatibility for legacy plaintext cache entries during rolling upgrades.
				resolvedSecret = conn.DownstreamAuth.Secret
			}
			if resolvedSecret != "" {
				entry = &downstreamAuth{
					Type:   conn.DownstreamAuth.Type,
					Secret: resolvedSecret,
				}
			}
		}
		if len(conn.CustomHeaders) > 0 {
			if entry == nil {
				entry = &downstreamAuth{}
			}
			entry.CustomHeaders = conn.CustomHeaders
		}
		if entry != nil {
			newAuth[id] = entry
		}
		if conn.SensitiveResponse {
			newSens[id] = true
		}
	}
	return newAuth, newSens
}

// loadConnectionAuth rebuilds the per-connection downstream-auth map from
// agp:connections. Called whenever connections are reloaded so newly-registered
// or rotated credentials take effect without a restart.
func (p *MCPProxy) loadConnectionAuth(ctx context.Context) {
	if p.rdb == nil {
		return
	}
	raw, err := p.rdb.Get(ctx, "agp:connections").Result()
	if err != nil || raw == "" {
		return
	}
	var mapping map[string]connectionEntry
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		p.logger.Warn("failed to parse agp:connections for downstream auth", "error", err)
		return
	}

	newAuth, newSens := p.buildConnectionMaps(mapping)

	p.connAuthMux.Lock()
	p.connAuth = newAuth
	p.connAuthMux.Unlock()
	p.sensitiveConnsMux.Lock()
	p.sensitiveConns = newSens
	p.sensitiveConnsMux.Unlock()
	p.logger.Info("loaded downstream connection auth", "count", len(newAuth))
}

func (p *MCPProxy) isSensitiveResponse(connectionID, toolName string) bool {
	if connectionID != "" {
		p.sensitiveConnsMux.RLock()
		sensConn := p.sensitiveConns[connectionID]
		p.sensitiveConnsMux.RUnlock()
		if sensConn {
			return true
		}
	}
	if toolName != "" {
		p.toolRoutingMux.RLock()
		e, ok := p.toolRouting[toolName]
		p.toolRoutingMux.RUnlock()
		if ok && e.Sensitive {
			return true
		}
	}
	return false
}

// authForConnection returns the downstream-auth descriptor for a connection, or nil.
func (p *MCPProxy) authForConnection(connectionID string) *downstreamAuth {
	p.connAuthMux.RLock()
	defer p.connAuthMux.RUnlock()
	return p.connAuth[connectionID]
}

// sensitiveKeys returns the built-in sensitive key set used for redaction.
// Per-tool extras arrive via requestRedactKeys/responseRedactKeys.
func (p *MCPProxy) sensitiveKeys() map[string]bool {
	merged := make(map[string]bool, len(defaultSensitiveKeys))
	for k := range defaultSensitiveKeys {
		merged[k] = true
	}
	return merged
}

// redactForStorage applies the redaction policy to a value destined for the
// audit log or event stream: global sensitive keys UNION the tool's per-param
// redact_response keys, matched recursively at any depth. Whole-body
// suppression was removed — redaction is param-level only.
func (p *MCPProxy) redactForStorage(connectionID, toolName string, v any) any {
	if v == nil {
		return nil
	}
	if p.isSensitiveResponse(connectionID, toolName) {
		return map[string]any{"_suppressed": true}
	}
	return redactValue(v, p.responseRedactKeys(toolName))
}

// responseRedactKeys returns global sensitive keys merged with the tool's
// per-param response redaction list.
func (p *MCPProxy) responseRedactKeys(toolName string) map[string]bool {
	merged := p.sensitiveKeys()
	p.toolRoutingMux.RLock()
	defer p.toolRoutingMux.RUnlock()
	if e, ok := p.toolRouting[toolName]; ok {
		for _, k := range e.RedactResponse {
			merged[strings.ToLower(k)] = true
		}
	}
	return merged
}

// requestRedactKeys returns global sensitive keys merged with the tool's
// per-param request redaction list.
func (p *MCPProxy) requestRedactKeys(toolName string) map[string]bool {
	merged := p.sensitiveKeys()
	p.toolRoutingMux.RLock()
	defer p.toolRoutingMux.RUnlock()
	if e, ok := p.toolRouting[toolName]; ok {
		for _, k := range e.RedactRequest {
			merged[strings.ToLower(k)] = true
		}
	}
	return merged
}

// LoadNativeTargets rebuilds the native-MCP target map exclusively from
// bank_connections cached in Redis (agp:connections). MCP targets are
// user-managed data registered via the Control Center UI — they are never
// sourced from environment variables.
func (p *MCPProxy) LoadNativeTargets(ctx context.Context) {
	targets := make(map[string]string)

	if p.rdb != nil {
		raw, err := p.rdb.Get(ctx, "agp:connections").Result()
		if err == nil && raw != "" {
			var mapping map[string]connectionEntry
			if err := json.Unmarshal([]byte(raw), &mapping); err == nil {
				for id, conn := range mapping {
					if conn.SourceType == "native_mcp" && conn.MCPURL != "" {
						targets[id] = conn.MCPURL
					}
				}
			}
		}
	}

	p.targetsMux.Lock()
	p.targets = targets
	p.targetsMux.Unlock()
	p.logger.Info("loaded native mcp targets from db/redis", "count", len(targets))
}

// getTarget returns the downstream URL for a registered service name (fails closed if empty or unknown).
func (p *MCPProxy) getTarget(serviceName string) (string, bool) {
	if serviceName == "" {
		return "", false
	}
	p.targetsMux.RLock()
	defer p.targetsMux.RUnlock()
	url, ok := p.targets[serviceName]
	return url, ok
}

// rangeTargets calls fn for each target (snapshot under read lock).
func (p *MCPProxy) rangeTargets(fn func(svcName, targetBaseURL string)) {
	p.targetsMux.RLock()
	defer p.targetsMux.RUnlock()
	for svcName, targetBaseURL := range p.targets {
		fn(svcName, targetBaseURL)
	}
}

// toolRouteEntry is the per-tool routing + redaction metadata cached by the
// backend under agp:tool_routing. The gateway uses it both to route tools/call
// to the correct downstream and to decide per-tool response redaction.
type toolRouteEntry struct {
	ConnectionID   string   `json:"connection_id"`
	Sensitive      bool     `json:"sensitive,omitempty"`
	RedactRequest  []string `json:"redact_request,omitempty"`  // keys scrubbed from logged/streamed request params
	RedactResponse []string `json:"redact_response,omitempty"` // keys scrubbed from logged/streamed response bodies
}

// LoadToolRouting reads the tool_name → {connection_id, redact_keys} mapping from
// Redis. This enables the gateway to route /mcp requests to the correct
// downstream based on the tool name in tools/call, without requiring a
// service-specific URL, and to apply per-tool response redaction.
func (p *MCPProxy) LoadToolRouting(ctx context.Context) {
	if p.rdb == nil {
		return
	}
	raw, err := p.rdb.Get(ctx, "agp:tool_routing").Result()
	if err != nil || raw == "" {
		return
	}
	var mapping map[string]toolRouteEntry
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		p.logger.Warn("failed to parse agp:tool_routing", "error", err)
		return
	}
	p.toolRoutingMux.Lock()
	p.toolRouting = mapping
	p.toolRoutingMux.Unlock()
	redactCount := 0
	for _, e := range mapping {
		if len(e.RedactRequest) > 0 || len(e.RedactResponse) > 0 {
			redactCount++
		}
	}
	p.logger.Info("loaded tool routing map", "count", len(mapping), "tools_with_redact_keys", redactCount)
}

// resolveServiceForTool returns the connection_id that owns the given tool.
func (p *MCPProxy) resolveServiceForTool(toolName string) string {
	p.toolRoutingMux.RLock()
	defer p.toolRoutingMux.RUnlock()
	if e, ok := p.toolRouting[toolName]; ok {
		return e.ConnectionID
	}
	return ""
}

// LoadPromptRouting reads the prompt_name → connection_id mapping from Redis.
// This enables the gateway to route prompts/get to the correct downstream.
func (p *MCPProxy) LoadPromptRouting(ctx context.Context) {
	if p.rdb == nil {
		return
	}
	raw, err := p.rdb.Get(ctx, "agp:prompt_routing").Result()
	if err != nil || raw == "" {
		return
	}
	var mapping map[string]string
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		p.logger.Warn("failed to parse agp:prompt_routing", "error", err)
		return
	}
	p.promptRoutingMux.Lock()
	p.promptRouting = mapping
	p.promptRoutingMux.Unlock()
	p.logger.Info("loaded prompt routing map", "count", len(mapping))
}

// resolveServiceForPrompt returns the connection_id that owns the given prompt.
func (p *MCPProxy) resolveServiceForPrompt(promptName string) string {
	p.promptRoutingMux.RLock()
	defer p.promptRoutingMux.RUnlock()
	return p.promptRouting[promptName]
}

// LoadResourceRouting reads the resource_uri → connection_id mapping from Redis.
// This enables the gateway to route resources/read to the correct downstream.
func (p *MCPProxy) LoadResourceRouting(ctx context.Context) {
	if p.rdb == nil {
		return
	}
	raw, err := p.rdb.Get(ctx, "agp:resource_routing").Result()
	if err != nil || raw == "" {
		return
	}
	var mapping map[string]string
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		p.logger.Warn("failed to parse agp:resource_routing", "error", err)
		return
	}
	p.resourceRoutingMux.Lock()
	p.resourceRouting = mapping
	p.resourceRoutingMux.Unlock()
	p.logger.Info("loaded resource routing map", "count", len(mapping))
}

// resolveServiceForResource returns the connection_id that owns the given resource URI.
func (p *MCPProxy) resolveServiceForResource(uri string) string {
	p.resourceRoutingMux.RLock()
	defer p.resourceRoutingMux.RUnlock()
	return p.resourceRouting[uri]
}

// SubscribeConnectionUpdates listens for connection/openapi config changes and
// reloads OpenAPI virtual targets so newly-registered specs take effect without
// a restart. Runs until ctx is cancelled.
func (p *MCPProxy) SubscribeConnectionUpdates(ctx context.Context) {
	if p.rdb == nil {
		return
	}
	streamName := "agp:config:stream"
	lastID := "$"

	// Periodic self-heal: the gateway may boot before the backend has
	// populated Redis (compose starts containers concurrently), leaving
	// routing/targets empty until the NEXT config event. Re-converge on a
	// timer so a stale/empty cache resolves within one interval.
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			p.LoadOpenAPISpecs(ctx)
			p.LoadToolRouting(ctx)
			p.LoadPromptRouting(ctx)
			p.LoadResourceRouting(ctx)
			p.LoadNativeTargets(ctx)
			p.loadConnectionAuth(ctx)
			continue
		default:
		}

		res, err := p.rdb.XRead(ctx, &redis.XReadArgs{
			Streams: []string{streamName, lastID},
			Block:   2 * time.Second,
		}).Result()

		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if err == redis.Nil {
				continue
			}
			time.Sleep(500 * time.Millisecond)
			continue
		}

		for _, stream := range res {
			for _, msg := range stream.Messages {
				lastID = msg.ID
				payloadRaw, ok := msg.Values["payload"]
				if !ok {
					continue
				}
				var payloadBytes []byte
				switch pl := payloadRaw.(type) {
				case string:
					payloadBytes = []byte(pl)
				case []byte:
					payloadBytes = pl
				default:
					continue
				}

				// Only reload targets when the change actually affects connections.
				// Agent-instance, class, policy, and fleet toggles publish on the
				// same channel but must not re-parse every OpenAPI spec. The
				// "openapi" type is a connection whose spec was re-ingested.
				var update struct {
					Type string `json:"type"`
				}
				if json.Unmarshal(payloadBytes, &update) != nil {
					continue
				}
				switch update.Type {
				case "connection", "openapi":
					p.LoadOpenAPISpecs(ctx)
					p.LoadToolRouting(ctx)
					p.LoadPromptRouting(ctx)
					p.LoadResourceRouting(ctx)
					p.LoadNativeTargets(ctx)
					p.loadConnectionAuth(ctx)
				case "tool":
					// A tool's sensitive_response flag changed — reload the routing
					// map (which carries the per-tool sensitive flag) so redaction
					// applies immediately.
					p.LoadToolRouting(ctx)
				case "redaction":
				}
			}
		}
	}
}

// --- ServeHTTP: MCP JSON-RPC Dispatch ---

func (p *MCPProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	reqStart := time.Now()

	// Step 1: Extract Agent Identity
	agentID, agentKind, err := p.extractIdentity(r)
	if err == nil && agentID != "" {
		r = r.WithContext(withAgentID(r.Context(), agentID))
	}
	if err != nil {
		scheme := "http"
		if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
			scheme = "https"
		}
		host := r.Host
		if xfh := r.Header.Get("X-Forwarded-Host"); xfh != "" {
			host = xfh
		}
		prmURL := fmt.Sprintf("%s://%s/.well-known/oauth-protected-resource", scheme, host)
		if qAgentID := r.URL.Query().Get("agent_id"); qAgentID != "" {
			prmURL += "?agent_id=" + url.QueryEscape(qAgentID)
		}
		w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer error="invalid_token", error_description="%s", resource_metadata="%s"`, err.Error(), prmURL))

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"error":             "unauthorized",
			"error_description": err.Error(),
		})
		return
	}

	// Step 2: Fetch Agent Config from ConfigCache (Redis with Backend fallback)
	agentCfg := p.configCache.Get(r.Context(), agentID)
	classID := agentCfg.ClassID
	allowedTools := agentCfg.EffectiveTools

	if agentCfg.Status == "revoked" {
		p.logger.Warn("request blocked by agent status revocation", "agent_id", agentID)
		// A revocation is a governance denial: it must leave a trace even though
		// it short-circuits before the gauntlet.
		p.recordOutcome(r.Context(), &outcomeParams{
			agentID:    agentID,
			classID:    classID,
			actionName: "killswitch",
			allowed:    false,
			denyStage:  "killswitch",
			denyRule:   "agent_revoked",
			denyRef:    agentID,
			reason:     "agent is revoked",
			timings:    GovernanceTimings{GovernanceTotal: ms(time.Since(reqStart))},
			totalMs:    ms(time.Since(reqStart)),
		})
		p.sendErrorResponse(w, r, nil, "agent is revoked")
		return
	}
	// Fail closed: if the config could not be determined (backend/Redis
	// unreachable, agent unknown), deny rather than fall through to permissive
	// agent-kind rules. Only an explicitly "active" agent may act.
	if agentCfg.Status != "active" {
		p.logger.Warn("request blocked: agent config not active", "agent_id", agentID, "status", agentCfg.Status)
		rule := "agent_not_active"
		if agentCfg.Status == "killed" {
			rule = "fleet_halt"
		}
		p.recordOutcome(r.Context(), &outcomeParams{
			agentID:    agentID,
			classID:    classID,
			actionName: "killswitch",
			allowed:    false,
			denyStage:  "killswitch",
			denyRule:   rule,
			denyRef:    agentID,
			reason:     "agent config unavailable or not active",
			timings:    GovernanceTimings{GovernanceTotal: ms(time.Since(reqStart))},
			totalMs:    ms(time.Since(reqStart)),
		})
		p.sendErrorResponse(w, r, nil, "agent config unavailable or not active")
		return
	}

	// Bound request size: MCP JSON-RPC payloads are small; anything larger is
	// abusive (memory-amplification DoS on a financial proxy).
	const maxMCPRequestBodyBytes = 1 << 20 // 1 MiB
	r.Body = http.MaxBytesReader(w, r.Body, maxMCPRequestBodyBytes)
	bodyBytes, err := io.ReadAll(r.Body)
	if err != nil {
		p.logger.Warn("request body rejected (size limit or read error)", "agent_id", agentID, "error", err)
		http.Error(w, "bad request: body too large or unreadable", http.StatusBadRequest)
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(bodyBytes))

	var rpcReq map[string]any
	if len(bodyBytes) > 0 {
		if err := json.Unmarshal(bodyBytes, &rpcReq); err != nil {
			// Fail closed: an unparseable body must never be forwarded to a
			// downstream (it would bypass the entire governance gauntlet).
			p.logger.Warn("request body is not valid JSON", "agent_id", agentID, "error", err)
			p.sendJSONRPCError(w, r, nil, -32700, "Parse error: request body is not valid JSON")
			return
		}
	}
	if rpcReq == nil {
		p.sendJSONRPCError(w, r, nil, -32600, "Invalid Request: empty body")
		return
	}

	method, _ := rpcReq["method"].(string)
	reqID := rpcReq["id"]

	// A request must have a method. Fail closed on anything else.
	if method == "" {
		p.sendJSONRPCError(w, r, reqID, -32600, "Invalid Request: missing method")
		return
	}

	// JSON-RPC notifications (no "id" field) must receive 202 Accepted per MCP spec.
	// VS Code's MCP client logs "Unexpected 200 response" for notifications that
	// get a 200 instead of 202.
	if reqID == nil && method != "" && strings.HasPrefix(method, "notifications/") {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusAccepted)
		return
	}

	// Default-deny ALLOWLIST — checked before routing so an unknown method can
	// never reach target resolution or a downstream. Everything forwarded from
	// here on is governed (killswitch → constraints → OPA → spend → audit).
	switch method {
	case "initialize", "ping", "tools/list", "tools/call",
		"resources/list", "resources/read", "prompts/list", "prompts/get":
		// governed below
	default:
		p.logger.Warn("request blocked: method not governed by the gateway", "agent_id", agentID, "method", method)
		p.sendJSONRPCError(w, r, reqID, -32601, fmt.Sprintf("Method %q is not governed by Reflex and is therefore not allowed", method))
		return
	}

	// Handle standard MCP ping heartbeats at the Gateway level
	if method == "ping" {
		res := map[string]any{
			"jsonrpc": "2.0",
			"id":      reqID,
			"result":  map[string]any{},
		}
		p.sendJSONRPCResponse(w, r, res)
		return
	}

	// Resolve the target service via routing maps. tools/call resolves by tool
	// name, prompts/get by prompt name, resources/read by resource URI.
	var serviceName string
	if method == "tools/call" {
		params, _ := rpcReq["params"].(map[string]any)
		toolName, _ := params["name"].(string)
		if toolName != "" {
			if resolved := p.resolveServiceForTool(toolName); resolved != "" {
				serviceName = resolved
				p.logger.Debug("resolved service via tool routing", "tool", toolName, "service", serviceName)
			}
		}
	} else if method == "prompts/get" {
		params, _ := rpcReq["params"].(map[string]any)
		promptName, _ := params["name"].(string)
		if promptName != "" {
			if resolved := p.resolveServiceForPrompt(promptName); resolved != "" {
				serviceName = resolved
				p.logger.Debug("resolved service via prompt routing", "prompt", promptName, "service", serviceName)
			}
		}
	} else if method == "resources/read" {
		params, _ := rpcReq["params"].(map[string]any)
		uri, _ := params["uri"].(string)
		if uri != "" {
			if resolved := p.resolveServiceForResource(uri); resolved != "" {
				serviceName = resolved
				p.logger.Debug("resolved service via resource routing", "uri", uri, "service", serviceName)
			}
		}
	}

	p.openAPIMux.RLock()
	openAPITarget, isOpenAPI := p.openAPITargets[serviceName]
	p.openAPIMux.RUnlock()

	if sessionID := r.Header.Get("Mcp-Session-Id"); sessionID != "" {
		p.trackSession(r.Context(), sessionID, agentID, agentKind, serviceName)
	}

	if isOpenAPI {
		p.handleOpenAPIRequest(w, r, openAPITarget, rpcReq, method, serviceName, agentID, agentKind, classID, allowedTools, agentCfg, reqStart)
		return
	}

	// Handle initialize at the gateway level — the gateway is the MCP server
	// from the client's perspective; downstream sessions are managed internally.
	if method == "initialize" {
		sessionID := fmt.Sprintf("sess_%d_%s", time.Now().UnixNano(), agentID)
		w.Header().Set("Mcp-Session-Id", sessionID)
		p.trackSession(r.Context(), sessionID, agentID, agentKind, serviceName)

		// Negotiate per the MCP spec: echo the client's version only when we
		// actually support it, otherwise respond with our latest supported
		// version. Echoing an untested version (e.g. "2030-01-01") claims
		// compatibility we don't have — the client would then build behavior
		// against spec features this gateway never implemented.
		clientProtocol := "2025-06-18"
		if params, ok := rpcReq["params"].(map[string]any); ok {
			if pv, ok := params["protocolVersion"].(string); ok && pv != "" {
				clientProtocol = pv
			}
		}
		clientProtocol = negotiateProtocolVersion(clientProtocol)

		res := map[string]any{
			"jsonrpc": "2.0",
			"id":      reqID,
			"result": map[string]any{
				"protocolVersion": clientProtocol,
				"capabilities": map[string]any{
					"tools":     map[string]any{},
					"prompts":   map[string]any{},
					"resources": map[string]any{},
				},
				"serverInfo": map[string]any{"name": "reflex-gateway", "version": "1.0.0"},
			},
		}
		p.sendJSONRPCResponse(w, r, res)
		return
	}

	if method == "tools/list" {
		// Always aggregate tools from all services
		p.handleAggregatedToolsList(w, r, bodyBytes, allowedTools)
		return
	}

	// Aggregated resources/list and prompts/list across all targets. Note: no
	// whitelist filtering happens here — the agent's tool list only gates
	// tools/call; prompt/resource exposure is governed by the per-item
	// "exposed" flag set during discovery.
	if method == "resources/list" || method == "prompts/list" {
		p.handleAggregatedList(w, r, bodyBytes, method)
		return
	}

	// Resolve target URL from service name (lock-safe; hot-reloadable)
	targetURL, ok := p.getTarget(serviceName)
	if !ok {
		// Audit the denial: a governed call that cannot reach its target is
		// still a governance decision and must leave a trace.
		p.logger.Warn("no downstream target configured for service", "service", serviceName, "agent_id", agentID)
		reason := fmt.Sprintf("no downstream MCP target configured for service %q — register a bank connection via the Control Center", serviceName)
		p.recordOutcome(r.Context(), &outcomeParams{
			agentID:    agentID,
			classID:    classID,
			actionName: method,
			allowed:    false,
			denyStage:  "constraint",
			denyRule:   "no_target_for_service",
			denyRef:    serviceName,
			reason:     reason,
			timings:    GovernanceTimings{GovernanceTotal: ms(time.Since(reqStart))},
			totalMs:    ms(time.Since(reqStart)),
		})
		p.sendErrorResponse(w, r, reqID, reason)
		return
	}

	if method == "tools/call" {
		p.handleToolsCall(w, r, rpcReq, reqID, targetURL, bodyBytes, serviceName, agentID, agentKind, classID, allowedTools, agentCfg, reqStart)
		return
	}

	// Governed resource/prompt reads. These don't move money, but they ARE an
	// exfiltration / prompt-injection surface, so they go through the same
	// killswitch → constraints → OPA → rate-limit pipeline (no spend commit).
	if method == "resources/read" || method == "prompts/get" {
		p.handleGovernedRead(w, r, rpcReq, reqID, method, targetURL, bodyBytes, serviceName, agentID, agentKind, classID, allowedTools, agentCfg, reqStart)
		return
	}

	// Unreachable: the allowlist above guarantees only governed methods with
	// handlers below ever reach this point, and every branch returns.
	p.logger.Warn("request fell through dispatch without a handler", "agent_id", agentID, "method", method)
	p.sendJSONRPCError(w, r, reqID, -32603, "Internal error: no handler for governed method")
}

// handleToolsCall processes an MCP tools/call request through the governance
// pipeline and proxies allowed calls to the downstream native MCP target.
func (p *MCPProxy) handleToolsCall(
	w http.ResponseWriter, r *http.Request,
	rpcReq map[string]any, reqID any,
	targetURL string, bodyBytes []byte,
	serviceName, agentID, agentKind, classID string,
	allowedTools []string, agentCfg *configcache.AgentConfig,
	reqStart time.Time,
) {
	params, _ := rpcReq["params"].(map[string]any)
	toolName, _ := params["name"].(string)
	args, _ := params["arguments"].(map[string]any)

	allowed, deny, timings, committedEntries := p.governCall(r.Context(), callKindTool, agentID, classID, agentKind, toolName, allowedTools, agentCfg, args)
	denyStage, denyRule, denyRef, reason := denyFields(deny)

	var responseData any
	var upstreamMs float64
	if allowed {
		var ok bool
		var respBytes []byte
		ok, respBytes, upstreamMs = p.proxyToTarget(w, r, targetURL, bodyBytes, serviceName)
		if !ok {
			// Downstream unreachable/5xx AFTER governance committed counters:
			// refund the budget and record a downstream-stage failure.
			p.rollbackCommittedEntries(committedEntries, agentID, toolName)
			allowed = false
			denyStage = "downstream"
			reason = fmt.Sprintf("downstream MCP server (%s) failed", targetURL)
		} else {
			responseData = p.parseResponseData(respBytes)
		}
	} else {
		p.logger.Warn("mcp tool execution DENIED", "agent_id", agentID, "tool", toolName, "stage", denyStage, "rule", denyRule, "ref", denyRef, "reason", reason)
		p.sendErrorResponse(w, r, reqID, reason)
	}
	downstreamMs := upstreamMs
	if !allowed {
		downstreamMs = 0
	}

	totalMs := ms(time.Since(reqStart))

	p.recordOutcome(r.Context(), &outcomeParams{
		agentID:      agentID,
		classID:      classID,
		actionName:   toolName,
		serviceName:  serviceName,
		allowed:      allowed,
		denyStage:    denyStage,
		denyRule:     denyRule,
		denyRef:      denyRef,
		reason:       reason,
		timings:      timings,
		downstreamMs: downstreamMs,
		totalMs:      totalMs,
		params:       args,
		responseData: responseData,
	})
}

// handleGovernedRead processes resources/read and prompts/get requests through
// the governance pipeline and proxies allowed calls downstream.
func (p *MCPProxy) handleGovernedRead(
	w http.ResponseWriter, r *http.Request,
	rpcReq map[string]any, reqID any, method string,
	targetURL string, bodyBytes []byte,
	serviceName, agentID, agentKind, classID string,
	allowedTools []string, agentCfg *configcache.AgentConfig,
	reqStart time.Time,
) {
	kind := callKindResource
	if method == "prompts/get" {
		kind = callKindPrompt
	}
	params, _ := rpcReq["params"].(map[string]any)
	// Strictly bind actionName to method so prompts/get cannot spoof params.uri.
	var actionName string
	if method == "prompts/get" {
		if uriVal, _ := params["uri"].(string); uriVal != "" {
			p.sendErrorResponse(w, r, reqID, "prompts/get must specify params.name without params.uri")
			return
		}
		actionName, _ = params["name"].(string)
	} else {
		actionName, _ = params["uri"].(string)
		if actionName == "" {
			actionName, _ = params["name"].(string)
		}
	}

	// Resources/prompts don't move money; governance still applies (killswitch,
	// constraints, OPA, rate-limit) but no spend counters are committed.
	allowed, deny, timings, committedEntries := p.governCall(r.Context(), kind, agentID, classID, agentKind, actionName, allowedTools, agentCfg, params)
	denyStage, denyRule, denyRef, reason := denyFields(deny)

	var responseData any
	var upstreamMs float64
	if allowed {
		var ok bool
		var respBytes []byte
		ok, respBytes, upstreamMs = p.proxyToTarget(w, r, targetURL, bodyBytes, serviceName)
		if !ok {
			p.rollbackCommittedEntries(committedEntries, agentID, actionName)
			allowed = false
			denyStage = "downstream"
			reason = fmt.Sprintf("downstream MCP server (%s) failed", targetURL)
		} else {
			responseData = p.parseResponseData(respBytes)
		}
	} else {
		p.logger.Warn("mcp resource/prompt access DENIED", "agent_id", agentID, "kind", string(kind), "action", actionName, "stage", denyStage, "reason", reason)
		p.sendErrorResponse(w, r, reqID, reason)
	}
	downstreamMs := upstreamMs
	if !allowed {
		downstreamMs = 0
	}

	totalMs := ms(time.Since(reqStart))

	p.recordOutcome(r.Context(), &outcomeParams{
		agentID:      agentID,
		classID:      classID,
		actionName:   fmt.Sprintf("%s:%s", method, actionName),
		serviceName:  serviceName,
		allowed:      allowed,
		denyStage:    denyStage,
		denyRule:     denyRule,
		denyRef:      denyRef,
		reason:       reason,
		timings:      timings,
		downstreamMs: downstreamMs,
		totalMs:      totalMs,
		responseData: responseData,
		params:       params,
	})
}
