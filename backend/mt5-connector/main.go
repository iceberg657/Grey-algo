package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
)

func main() {
	cfg, err := config.LoadFromEnv()
	if err != nil {
		log.Fatalf("[MT5-Connector] Configuration error: %v", err)
	}

	mux := http.NewServeMux()
	svc, err := connector.NewServiceStrict(cfg)
	if err != nil {
		log.Fatalf("[MT5-Connector] Execution ledger initialization failed (fail-closed): %v", err)
	}
	handler := svc.RegisterRoutes(mux)

	writeTimeout := cfg.LatencyRequestTimeout + 15*time.Second
	if writeTimeout < 30*time.Second {
		writeTimeout = 30 * time.Second
	}

	addr := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	srv := &http.Server{
		Addr:         addr,
		Handler:      handler,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: writeTimeout,
		IdleTimeout:  60 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	go func() {
		log.Printf("[MT5-Connector] Starting GreyAlpha MT5 Connector on http://%s (TradingEnabled=%v, DemoExecutionEnabled=%v, TradingKillSwitch=%v, AuthRequired=true, Prod=%v)", addr, cfg.TradingEnabled, cfg.DemoExecutionEnabled, cfg.TradingKillSwitch, cfg.IsProduction)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[MT5-Connector] Server error: %v", err)
		}
	}()

	// On-demand lifecycle: NEVER auto-dial or reconnect MT5 accounts on server startup.
	// Any prior sessions from before a restart are marked disconnected until explicit user action.
	if marked, recErr := svc.MarkRestartedSessionsDisconnected(); recErr != nil {
		log.Printf("[MT5-Connector] Previous session metadata check warning: %v", recErr)
	} else if marked > 0 {
		log.Printf("[MT5-Connector] Marked %d prior MT5 session(s) disconnected after connector restart (explicit user reconnect required)", marked)
	}
	if ambig, execRecErr := svc.RecoverExecutionOnRestart(); execRecErr != nil {
		log.Printf("[MT5-Connector] Execution ledger recovery warning: %v", execRecErr)
	} else if ambig > 0 {
		log.Printf("[MT5-Connector] Marked %d in-flight demo execution record(s) AMBIGUOUS after restart (reconcile before retry)", ambig)
	}

	<-stop
	log.Println("[MT5-Connector] Shutting down gracefully...")

	svc.Shutdown()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := srv.Shutdown(ctx); err != nil {
		log.Printf("[MT5-Connector] Shutdown error: %v", err)
	}
	log.Println("[MT5-Connector] Stopped.")
}
