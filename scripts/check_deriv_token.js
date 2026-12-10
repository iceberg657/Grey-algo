#!/usr/bin/env node

/**
 * Deriv API Token Verification Utility
 * 
 * Usage:
 *   node scripts/check_deriv_token.js <YOUR_DERIV_TOKEN>
 * 
 * Or run without arguments to check tokens from environment variables:
 *   node scripts/check_deriv_token.js
 */

const WebSocket = require('ws');

// Colors for terminal output
const RESET = '\x1b[0m';
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';
const BOLD = '\x1b[1m';

async function verifyToken(token, label = 'Deriv Token') {
    return new Promise((resolve) => {
        if (!token || token.trim() === '') {
            resolve({
                success: false,
                label,
                message: 'No token provided. Pass as argument or set in environment.'
            });
            return;
        }

        const cleanToken = token.trim();
        const masked = cleanToken.length > 8 
            ? `${cleanToken.substring(0, 4)}...${cleanToken.substring(cleanToken.length - 4)}` 
            : '***';

        console.log(`\n${CYAN}${BOLD}[Testing]${RESET} Connecting to Deriv WebSocket for ${BOLD}${label}${RESET} (${masked})...`);

        // Connect to Deriv API WebSocket endpoint
        const wsUrl = 'wss://ws.derivws.com/websockets/v3?app_id=1089';
        const ws = new WebSocket(wsUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Origin': 'https://app.deriv.com'
            },
            handshakeTimeout: 10000
        });

        let isDone = false;
        const timer = setTimeout(() => {
            if (!isDone) {
                isDone = true;
                try { ws.terminate(); } catch (e) {}
                resolve({
                    success: false,
                    label,
                    masked,
                    message: 'Connection timed out after 10 seconds. Check your internet connection.'
                });
            }
        }, 10000);

        ws.on('open', () => {
            console.log(`${CYAN}Connected to Deriv WebSocket. Sending authorization request...${RESET}`);
            ws.send(JSON.stringify({ authorize: cleanToken }));
        });

        ws.on('message', (raw) => {
            if (isDone) return;
            isDone = true;
            clearTimeout(timer);

            try {
                const response = JSON.parse(raw.toString());

                if (response.error) {
                    resolve({
                        success: false,
                        label,
                        masked,
                        code: response.error.code,
                        message: response.error.message
                    });
                } else if (response.authorize) {
                    const auth = response.authorize;
                    resolve({
                        success: true,
                        label,
                        masked,
                        loginid: auth.loginid,
                        email: auth.email,
                        currency: auth.currency,
                        balance: auth.balance,
                        is_virtual: Boolean(auth.is_virtual),
                        fullname: auth.fullname,
                        scopes: auth.scopes || [],
                        country: auth.country,
                        account_list: auth.account_list || []
                    });
                } else {
                    resolve({
                        success: false,
                        label,
                        masked,
                        message: `Unexpected response: ${JSON.stringify(response)}`
                    });
                }
            } catch (err) {
                resolve({
                    success: false,
                    label,
                    masked,
                    message: `Failed to parse response: ${err.message}`
                });
            } finally {
                try { ws.close(); } catch (e) {}
            }
        });

        ws.on('error', (err) => {
            if (isDone) return;
            isDone = true;
            clearTimeout(timer);
            resolve({
                success: false,
                label,
                masked,
                message: `WebSocket error: ${err.message}`
            });
        });
    });
}

async function main() {
    const args = process.argv.slice(2);
    const tokensToCheck = [];

    if (args.length > 0) {
        tokensToCheck.push({ token: args[0], label: 'Command-Line Token' });
    } else {
        if (process.env.DERIV_API_TOKEN) {
            tokensToCheck.push({ token: process.env.DERIV_API_TOKEN, label: 'DERIV_API_TOKEN (Env)' });
        }
        if (process.env.TRADE_NOTIFICATION_DERIV_TOKEN) {
            tokensToCheck.push({ token: process.env.TRADE_NOTIFICATION_DERIV_TOKEN, label: 'TRADE_NOTIFICATION_DERIV_TOKEN (Env)' });
        }
        if (tokensToCheck.length === 0) {
            console.log(`${YELLOW}No tokens specified and no environment variables found.${RESET}`);
            console.log(`\nUsage:\n  node scripts/check_deriv_token.js <YOUR_DERIV_API_TOKEN>\n`);
            process.exit(1);
        }
    }

    console.log(`\n${BOLD}========================================${RESET}`);
    console.log(`${BOLD}  DERIV API TOKEN STATUS VERIFIER  ${RESET}`);
    console.log(`${BOLD}========================================${RESET}`);

    for (const item of tokensToCheck) {
        const result = await verifyToken(item.token, item.label);

        console.log(`\n----------------------------------------`);
        console.log(`Token Label:  ${BOLD}${result.label}${RESET}`);
        if (result.masked) console.log(`Token Mask:   ${result.masked}`);

        if (result.success) {
            console.log(`Status:       ${GREEN}${BOLD}ACTIVE VALID TOKEN${RESET} (Verified)`);
            console.log(`Login ID:     ${CYAN}${result.loginid}${RESET}`);
            console.log(`Account Type: ${result.is_virtual ? 'Demo / Virtual Account' : 'REAL Money Account'}`);
            console.log(`Balance:      ${GREEN}${result.balance} ${result.currency}${RESET}`);
            console.log(`Owner Email:  ${result.email}`);
            console.log(`Permissions:  [${result.scopes.join(', ')}]`);
            if (result.country) console.log(`Country:      ${result.country}`);
        } else {
            console.log(`Status:       ${RED}${BOLD}INVALID OR EXPIRED${RESET}`);
            if (result.code) console.log(`Error Code:   ${RED}${result.code}${RESET}`);
            console.log(`Details:      ${result.message}`);
        }
        console.log(`----------------------------------------`);
    }

    console.log(`\n`);
}

main();
