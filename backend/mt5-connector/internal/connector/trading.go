package connector

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/execution/demo_gate"
	"greyalpha/backend/mt5-connector/internal/security"
)

func decodeStrictJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, dst interface{}, allowEmpty bool) error {
	if r.Body == nil {
		if allowEmpty {
			return nil
		}
		return errors.New("request body is required")
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		if allowEmpty && errors.Is(err, io.EOF) {
			return nil
		}
		return err
	}
	var trailing struct{}
	if err := dec.Decode(&trailing); err != io.EOF {
		return errors.New("request body must contain a single JSON object without trailing data")
	}
	return nil
}

func resolveIdempotencyKey(bodyKey, headerKey string) (string, error) {
	b := strings.TrimSpace(bodyKey)
	h := strings.TrimSpace(headerKey)
	if b != "" && h != "" && b != h {
		return "", broker.ErrIdempotencyMismatch
	}
	if b != "" {
		return b, nil
	}
	return h, nil
}

func (s *Service) requireExecutionEngine(w http.ResponseWriter) bool {
	if s.execution != nil {
		return true
	}
	if s.executionInitErr != nil {
		writeError(w, http.StatusServiceUnavailable, "durable execution ledger unavailable (fail-closed)")
		return false
	}
	writeError(w, http.StatusServiceUnavailable, "execution engine unavailable")
	return false
}

func (s *Service) handleTradingExecutionStatus(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	status, err := s.execution.Status(ctx, sc, adapter)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Service) handleTradingPreflight(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req execution.SubmitOrderRequest
	if err := decodeStrictJSON(w, r, 32*1024, &req, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	resp, err := s.execution.Preflight(ctx, sc, adapter, req)
	if err != nil {
		writeTradingPreflightRejection(w, err, resp)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleTradingPreviewOrder(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req execution.SubmitOrderRequest
	if err := decodeStrictJSON(w, r, 32*1024, &req, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	resp, err := s.execution.PreviewOrder(ctx, sc, adapter, req)
	if err != nil {
		writeTradingPreviewRejection(w, err, resp)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleTradingLookupOrderStatus(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	idempotencyKey := strings.TrimSpace(r.PathValue("key"))
	if idempotencyKey == "" {
		idempotencyKey = strings.TrimSpace(r.URL.Query().Get("idempotencyKey"))
	}
	if ownerUID == "" || sessionID == "" || idempotencyKey == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header, session ID, or idempotency key")
		return
	}
	if len(idempotencyKey) > 128 {
		writeError(w, http.StatusBadRequest, "invalid idempotency key length")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	rec, found, err := s.execution.LookupExecutionStatus(ownerUID, sessionID, idempotencyKey)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, map[string]interface{}{
			"error":          "execution record not found for owner and session",
			"code":           "EXECUTION_NOT_FOUND",
			"idempotencyKey": idempotencyKey,
			"readOnly":       true,
			"resubmitted":    false,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"sessionId":      sessionID,
		"idempotencyKey": rec.IdempotencyKey,
		"readOnly":       true,
		"resubmitted":    false,
		"record":         rec,
		"checkedAt":      time.Now().UTC(),
	})
}

func (s *Service) handleTradingSubmitOrder(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req execution.SubmitOrderRequest
	if err := decodeStrictJSON(w, r, 32*1024, &req, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID, s.execution.GateCheck, s.execution.WithDispatchGate)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	outcome, err := s.execution.SubmitOrder(ctx, sc, adapter, req)
	if err != nil {
		writeTradingErr(w, err, &outcome)
		return
	}
	writeJSON(w, http.StatusOK, outcome)
}

func (s *Service) handleTradingListPositions(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	positions, err := s.execution.ListPositions(ctx, sc, adapter)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"sessionId": sessionID,
		"brokerId":  sc.BrokerID,
		"server":    sc.Server,
		"count":     len(positions),
		"positions": positions,
		"fetchedAt": time.Now().UTC(),
	})
}

func (s *Service) handleTradingModifyPosition(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	ticketStr := strings.TrimSpace(r.PathValue("ticket"))
	if ownerUID == "" || sessionID == "" || ticketStr == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header, session ID, or position ticket")
		return
	}
	ticket, err := strconv.ParseInt(ticketStr, 10, 64)
	if err != nil || ticket <= 0 {
		writeError(w, http.StatusBadRequest, "invalid numeric position ticket")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req broker.ModifyPositionRequest
	if err := decodeStrictJSON(w, r, 16*1024, &req, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	req.Ticket = ticket
	if req.PositionID == "" {
		req.PositionID = ticketStr
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID, s.execution.GateCheck, s.execution.WithDispatchGate)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	outcome, err := s.execution.ModifyPosition(ctx, sc, adapter, req)
	if err != nil {
		writeTradingErr(w, err, &outcome)
		return
	}
	writeJSON(w, http.StatusOK, outcome)
}

func (s *Service) handleTradingClosePosition(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	ticketStr := strings.TrimSpace(r.PathValue("ticket"))
	if ownerUID == "" || sessionID == "" || ticketStr == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header, session ID, or position ticket")
		return
	}
	ticket, err := strconv.ParseInt(ticketStr, 10, 64)
	if err != nil || ticket <= 0 {
		writeError(w, http.StatusBadRequest, "invalid numeric position ticket")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req broker.ClosePositionRequest
	if err := decodeStrictJSON(w, r, 16*1024, &req, true); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	req.Ticket = ticket
	if req.PositionID == "" {
		req.PositionID = ticketStr
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID, s.execution.GateCheck, s.execution.WithDispatchGate)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	outcome, err := s.execution.ClosePosition(ctx, sc, adapter, req)
	if err != nil {
		writeTradingErr(w, err, &outcome)
		return
	}
	writeJSON(w, http.StatusOK, outcome)
}

func (s *Service) handleTradingListPendingOrders(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	orders, err := s.execution.ListPendingOrders(ctx, sc, adapter)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"sessionId":     sessionID,
		"brokerId":      sc.BrokerID,
		"server":        sc.Server,
		"count":         len(orders),
		"pendingOrders": orders,
		"fetchedAt":     time.Now().UTC(),
	})
}

func (s *Service) handleTradingModifyPendingOrder(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	ticketStr := strings.TrimSpace(r.PathValue("ticket"))
	if ownerUID == "" || sessionID == "" || ticketStr == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header, session ID, or order ticket")
		return
	}
	ticket, err := strconv.ParseInt(ticketStr, 10, 64)
	if err != nil || ticket <= 0 {
		writeError(w, http.StatusBadRequest, "invalid numeric order ticket")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req broker.ModifyOrderRequest
	if err := decodeStrictJSON(w, r, 16*1024, &req, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	req.Ticket = ticket
	if req.OrderID == "" {
		req.OrderID = ticketStr
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID, s.execution.GateCheck, s.execution.WithDispatchGate)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	outcome, err := s.execution.ModifyPendingOrder(ctx, sc, adapter, req)
	if err != nil {
		writeTradingErr(w, err, &outcome)
		return
	}
	writeJSON(w, http.StatusOK, outcome)
}

func (s *Service) handleTradingCancelPendingOrder(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	ticketStr := strings.TrimSpace(r.PathValue("ticket"))
	if ownerUID == "" || sessionID == "" || ticketStr == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header, session ID, or order ticket")
		return
	}
	ticket, err := strconv.ParseInt(ticketStr, 10, 64)
	if err != nil || ticket <= 0 {
		writeError(w, http.StatusBadRequest, "invalid numeric order ticket")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var req broker.CancelOrderRequest
	if err := decodeStrictJSON(w, r, 8*1024, &req, true); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	req.Ticket = ticket
	if req.OrderID == "" {
		req.OrderID = ticketStr
	}
	idemKey, idemErr := resolveIdempotencyKey(req.IdempotencyKey, r.Header.Get("Idempotency-Key"))
	if idemErr != nil {
		writeTradingErr(w, idemErr, nil)
		return
	}
	req.IdempotencyKey = idemKey

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID, s.execution.GateCheck, s.execution.WithDispatchGate)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	outcome, err := s.execution.CancelPendingOrder(ctx, sc, adapter, req)
	if err != nil {
		writeTradingErr(w, err, &outcome)
		return
	}
	writeJSON(w, http.StatusOK, outcome)
}

func (s *Service) handleTradingHistory(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var from, to time.Time
	if rawFrom := strings.TrimSpace(r.URL.Query().Get("from")); rawFrom != "" {
		if parsed, err := time.Parse(time.RFC3339, rawFrom); err == nil {
			from = parsed.UTC()
		}
	}
	if rawTo := strings.TrimSpace(r.URL.Query().Get("to")); rawTo != "" {
		if parsed, err := time.Parse(time.RFC3339, rawTo); err == nil {
			to = parsed.UTC()
		}
	}

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	resp, err := s.execution.History(ctx, sc, adapter, from, to)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleTradingReconcile(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header or session ID")
		return
	}
	if !s.requireExecutionEngine(w) {
		return
	}

	var since time.Time
	if rawSince := strings.TrimSpace(r.URL.Query().Get("since")); rawSince != "" {
		if parsed, err := time.Parse(time.RFC3339, rawSince); err == nil {
			since = parsed.UTC()
		}
	}

	adapter, sc, err := s.sessions.GetOwnedBrokerAdapter(ownerUID, sessionID, s.execution.GateCheck)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	resp, err := s.execution.Reconcile(ctx, sc, adapter, since)
	if err != nil {
		writeTradingErr(w, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

type operatorKillSwitchRequest struct {
	Engaged *bool  `json:"engaged"`
	Reason  string `json:"reason,omitempty"`
}

func (s *Service) handleOperatorGetKillSwitch(w http.ResponseWriter, _ *http.Request) {
	if !s.requireExecutionEngine(w) {
		return
	}
	writeJSON(w, http.StatusOK, s.execution.GetOperatorKillSwitchStatus())
}

func (s *Service) handleOperatorSetKillSwitch(w http.ResponseWriter, r *http.Request) {
	if !s.requireExecutionEngine(w) {
		return
	}
	var req operatorKillSwitchRequest
	if err := decodeStrictJSON(w, r, 4*1024, &req, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload: "+err.Error())
		return
	}
	if req.Engaged == nil {
		writeError(w, http.StatusBadRequest, "field 'engaged' (boolean) is required")
		return
	}
	if *req.Engaged {
		if err := s.execution.EngageKillSwitch(req.Reason); err != nil {
			status := s.execution.GetOperatorKillSwitchStatus()
			writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
				"error":     err.Error(),
				"code":      "KILL_SWITCH_PERSIST_FAILED",
				"persisted": false,
				"status":    status,
			})
			return
		}
		writeJSON(w, http.StatusOK, s.execution.GetOperatorKillSwitchStatus())
		return
	}

	if err := s.execution.ReleaseKillSwitch(req.Reason); err != nil {
		status := s.execution.GetOperatorKillSwitchStatus()
		if errors.Is(err, broker.ErrKillSwitchActive) {
			writeJSON(w, http.StatusLocked, map[string]interface{}{
				"error":  err.Error(),
				"code":   "KILL_SWITCH_ENV_LOCKED",
				"status": status,
			})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
			"error":     err.Error(),
			"code":      "KILL_SWITCH_PERSIST_FAILED",
			"persisted": false,
			"status":    status,
		})
		return
	}
	writeJSON(w, http.StatusOK, s.execution.GetOperatorKillSwitchStatus())
}

func writeTradingPreflightRejection(w http.ResponseWriter, err error, resp execution.PreflightResponse) {
	status, code := classifyTradingHTTPStatus(err)
	writeJSON(w, status, map[string]interface{}{
		"error":            err.Error(),
		"code":             code,
		"status":           status,
		"executionAllowed": resp.ExecutionAllowed,
		"demoGate":         resp.DemoGate,
		"validation":       resp.Validation,
		"checkedAt":        resp.CheckedAt,
	})
}

func writeTradingPreviewRejection(w http.ResponseWriter, err error, resp execution.OrderPreviewResponse) {
	status, code := classifyTradingHTTPStatus(err)
	writeJSON(w, status, map[string]interface{}{
		"error":               err.Error(),
		"code":                code,
		"status":              status,
		"readOnly":            resp.ReadOnly,
		"dispatched":          resp.Dispatched,
		"reservedIdempotency": resp.ReservedIdempotency,
		"executionAllowed":    resp.ExecutionAllowed,
		"valid":               resp.Valid,
		"order":               resp.Order,
		"validation":          resp.Validation,
		"constraints":         resp.Constraints,
		"estimatedMargin":     resp.EstimatedMargin,
		"slTp":                resp.SLTP,
		"demoGate":            resp.DemoGate,
		"warnings":            resp.Warnings,
		"rejectionReasons":    resp.RejectionReasons,
		"rejectionReason":     resp.RejectionReason,
		"checkedAt":           resp.CheckedAt,
	})
}

func writeTradingErr(w http.ResponseWriter, err error, outcome *execution.ExecutionOutcome) {
	status, code := classifyTradingHTTPStatus(err)
	payload := map[string]interface{}{
		"error":     err.Error(),
		"code":      code,
		"status":    status,
		"timestamp": time.Now().UnixMilli(),
	}
	if outcome != nil {
		payload["report"] = outcome.Record
		payload["audit"] = outcome.Audit
	}
	writeJSON(w, status, payload)
}

func classifyTradingHTTPStatus(err error) (int, string) {
	switch {
	case errors.Is(err, ErrSessionNotFound):
		return http.StatusNotFound, "SESSION_NOT_FOUND"
	case errors.Is(err, ErrSessionForbidden), errors.Is(err, demo_gate.ErrOwnerForbidden):
		return http.StatusForbidden, "OWNER_FORBIDDEN"
	case errors.Is(err, broker.ErrLiveAccountBlocked), errors.Is(err, ErrLiveAccountProhibited):
		return http.StatusForbidden, "LIVE_ACCOUNT_BLOCKED"
	case errors.Is(err, broker.ErrAccountNotAllowlisted):
		return http.StatusForbidden, "ACCOUNT_NOT_ALLOWLISTED"
	case errors.Is(err, broker.ErrBrokerNotFound), errors.Is(err, security.ErrUntrustedBrokerTLS):
		return http.StatusForbidden, "UNAUDITED_BROKER_BLOCKED"
	case errors.Is(err, broker.ErrTradingDisabled):
		return http.StatusLocked, "TRADING_DISABLED"
	case errors.Is(err, broker.ErrKillSwitchActive):
		return http.StatusLocked, "KILL_SWITCH_ACTIVE"
	case errors.Is(err, broker.ErrExecutionNotSupported):
		return http.StatusNotImplemented, "EXECUTION_UNSUPPORTED"
	case errors.Is(err, ErrSessionDisconnected), errors.Is(err, broker.ErrSessionNotConnected):
		return http.StatusConflict, "SESSION_NOT_CONNECTED"
	case errors.Is(err, broker.ErrDuplicateIdempotencyKey):
		return http.StatusConflict, "DUPLICATE_IDEMPOTENCY_KEY"
	case errors.Is(err, broker.ErrIdempotencyMismatch):
		return http.StatusUnprocessableEntity, "IDEMPOTENCY_MISMATCH"
	case errors.Is(err, broker.ErrAmbiguousOutcome):
		return http.StatusConflict, "AMBIGUOUS_EXECUTION"
	case errors.Is(err, broker.ErrInvalidOrder), errors.Is(err, ErrInvalidSessionRequest):
		return http.StatusBadRequest, "INVALID_ORDER"
	default:
		return http.StatusBadGateway, "BROKER_EXECUTION_ERROR"
	}
}
