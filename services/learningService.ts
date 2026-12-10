
import { db, auth } from '../firebase';
import { collectionGroup, getDocs, query, orderBy, limit, addDoc, collection, where } from 'firebase/firestore';
import { Trade } from '../types';
import { sanitizeForFirestore } from '../utils/firestoreUtils.js';
import { GREYALPHA_IDENTITY } from './identity.js';

const STORAGE_KEY = 'greyalpha_automl_stats';
const STRATEGIES_KEY = 'greyalpha_learned_strategies';
const MAX_SESSIONS_PER_DAY = 3; // Increased for global learning

interface DailyStats {
    date: string;
    count: number;
    maxForDay: number;
}

export const getDailyStats = (): DailyStats => {
    try {
        const str = localStorage.getItem(STORAGE_KEY);
        const now = new Date();
        const today = now.toDateString();
        
        if (str) {
            const data = JSON.parse(str);
            if (data.date === today) {
                return { ...data, maxForDay: MAX_SESSIONS_PER_DAY };
            }
        }
        // Reset or Initialize for new day
        const newStats = { date: today, count: 0, maxForDay: MAX_SESSIONS_PER_DAY };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(newStats));
        return newStats;
    } catch {
        return { date: new Date().toDateString(), count: 0, maxForDay: MAX_SESSIONS_PER_DAY };
    }
};

export const incrementDailyCount = () => {
    const stats = getDailyStats();
    stats.count += 1;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
};

export const canLearnMoreToday = () => {
    const stats = getDailyStats();
    return stats.count < stats.maxForDay;
};

export const getRecentLessons = async (): Promise<string[]> => {
    const user = auth.currentUser;
    if (!user) return [];

    try {
        const tradesRef = collection(db, 'users', user.uid, 'trades');
        // Fetch last 20 trades to find those with outcomes
        const q = query(tradesRef, orderBy('timestamp', 'desc'), limit(20));
        const snapshot = await getDocs(q);
        
        return snapshot.docs
            .map(doc => ({ id: doc.id, ...doc.data() } as Trade))
            .filter(t => t.outcome === 'Win' || t.outcome === 'Loss')
            .map(data => {
                const outcomeEmoji = data.outcome === 'Win' ? '✅' : '❌';
                const reason = data.notes ? `Reason: ${data.notes}` : 'No specific notes provided.';
                return `${outcomeEmoji} ${data.asset} ${data.signal} - ${data.outcome}. ${reason}`;
            })
            .slice(0, 5); // Just the most recent 5 lessons
    } catch (e) {
        console.error("Failed to fetch lessons:", e);
        return [];
    }
};

export interface AgentSkill {
    ruleName: string;
    triggerTags: string[];
    condition: string;
    procedure: string;
    version?: number;
    updatedAt?: number;
}

export const getLearnedStrategies = async (): Promise<string[]> => {
    try {
        // First get local strategies
        const stored = localStorage.getItem(STRATEGIES_KEY);
        const local = stored ? JSON.parse(stored) : [];

        // Global skills (the new structured AgentSkill format)
        const globalRef = collection(db, 'learned_rules');
        const q = query(globalRef, orderBy('timestamp', 'desc'), limit(15));
        const snapshot = await getDocs(q);
        
        const globalDetailed = snapshot.docs.map(doc => {
            const data = doc.data();
            if (data.procedure && data.condition) {
                // Formatting the structured JSON into structural rule string
                return `### LEARNED RULE: ${data.ruleName || 'Optimization'}\n- Condition: ${data.condition}\n- Optimized Action: ${data.procedure}`;
            }
            return data.rule; // Fallback for old simple string rules
        }).filter(Boolean);

        // Active Auto ML strategy
        const autoMLRef = collection(db, 'auto_ml_strategies');
        const qAutoML = query(autoMLRef, where('isActive', '==', true), limit(1));
        const autoMLSnapshot = await getDocs(qAutoML);
        const autoML = autoMLSnapshot.docs.map(doc => doc.data().rules);

        // Get recent personal lessons
        const lessons = await getRecentLessons();

        // Combine and keep unique
        return Array.from(new Set([...globalDetailed, ...local, ...autoML, ...lessons])).slice(0, 25);
    } catch (e) {
        console.error("Failed to fetch strategies:", e);
        const stored = localStorage.getItem(STRATEGIES_KEY);
        return stored ? JSON.parse(stored) : [];
    }
};

const saveStrategy = (strategy: string) => {
    const stored = localStorage.getItem(STRATEGIES_KEY);
    const current = stored ? JSON.parse(stored) : [];
    if (!current.includes(strategy)) {
        const updated = [strategy, ...current].slice(0, 20);
        localStorage.setItem(STRATEGIES_KEY, JSON.stringify(updated));
    }
};

export const performAutoLearning = async (): Promise<string | null> => {
    const user = auth.currentUser;
    if (!user || !canLearnMoreToday()) return null;

    const isSuperAdmin = user.email?.toLowerCase() === 'ma8138498@gmail.com';

    try {
        // Admin reads cross-user trades; standard users inspect only their own trade log to comply with Firestore rules
        const tradesQuery = isSuperAdmin
            ? query(collectionGroup(db, 'trades'), orderBy('timestamp', 'desc'), limit(50))
            : query(collection(db, 'users', user.uid, 'trades'), orderBy('timestamp', 'desc'), limit(50));
        const snapshot = await getDocs(tradesQuery);

        const trades = snapshot.docs.map(doc => {
            const data = doc.data();
            return {
                asset: data.asset,
                signal: data.signal,
                outcome: data.outcome,
                confidence: data.signalData?.confidence,
                timeframe: data.signalData?.timeframe,
                reasoning: data.signalData?.reasoning?.slice(0, 2)
            };
        });

        let prompt = `${GREYALPHA_IDENTITY}
        
        Discover a new actionable SMC/ICT trading rule or insight based on recent market behavior. Output strictly the rule in one concise sentence.`;

        if (trades.length > 10) {
            prompt = `${GREYALPHA_IDENTITY}
            
            Analyze these ${trades.length} recent trades: ${JSON.stringify(trades)}. 
            Identify patterns in 'Win' vs 'Loss' trades. 
            What specific market conditions or signal parameters lead to higher probability? 
            What should we filter out? 
            Provide ONE new concise, actionable trading rule to increase probability and filter out bad trades. 
            Output strictly the rule in one sentence.`;
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 65000);
        let data: any = null;
        try {
            const res = await fetch('/api/gemini/analyze', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'gemini-3.1-flash-lite',
                    contents: [{ parts: [{ text: prompt }] }],
                    config: {
                        temperature: 0.7,
                        maxOutputTokens: 1024,
                        thinkingConfig: { thinkingLevel: 'MINIMAL' }
                    },
                    timeoutMs: 30000
                }),
                signal: controller.signal
            });
            if (!res.ok) return null;
            data = await res.json();
        } finally {
            clearTimeout(timeoutId);
        }

        const { extractNonThoughtText } = await import('../utils/jsonSanitizer.js');
        const strategy = extractNonThoughtText(data).trim() || null;

        if (strategy) {
            saveStrategy(strategy);

            if (isSuperAdmin && trades.length > 10) {
                try {
                    const globalStrategy = sanitizeForFirestore({
                        rule: strategy,
                        timestamp: Date.now(),
                        sourceCount: trades.length,
                        confidence: 85
                    });
                    await addDoc(collection(db, 'global_strategies'), globalStrategy);
                } catch (e) {
                    console.warn("Notice saving global strategy:", e);
                }
            }
        }
        return strategy;
    } catch (e) {
        console.warn("Learning cycle notice:", e);
        return null;
    }
};

export const generateLessonFromTradeLog = async (tradeId?: string) => {
    const user = auth.currentUser;
    if (!user) return null;
    
    try {
        const tradesRef = collection(db, 'users', user.uid, 'trades');
        // Fetch the last 20 to find completed trades
        const q = query(tradesRef, orderBy('timestamp', 'desc'), limit(20));
        const snapshot = await getDocs(q);
        
        // Filter ONLY trades that have a defined outcome (Win/Loss)
        const trades = snapshot.docs
            .map(doc => doc.data())
            .filter(t => t.outcome === 'Win' || t.outcome === 'Loss')
            .slice(0, 15); // take the last 15 completed ones
        
        if (trades.length === 0) {
           return null;
        }

        const metaPrompt = `
You are an expert Meta-Cognitive Analyzer. Your job is to review the execution trajectory of a trading agent and extract architectural improvements, structural rules, or behavioral corrections to aggressively prevent losing streaks and shift towards absolute profitability.

### RECENT EXECUTION LOG:
${JSON.stringify(trades, null, 2)}

### INSTRUCTIONS:
1. Analyze why the recent trades failed (Losses) or succeeded (Wins). Pay special attention to the Losses and what caused them (e.g., bad market condition, early entry, wrong session, ignored resistance).
2. Identify the exact moment a choice led to an error, a bad setup, or a trap.
3. Synthesize this finding into highly dense, portable procedural instructions ("Skills"). These skills must act as STRICT FILTERS to prevent the agent from taking similar losing setups in the future.
4. Output the result strictly in JSON. If no significant optimization or error pattern is found, return an empty array.

### OUTPUT SCHEMA (JSON):
{
  "newSkills": [
    {
      "ruleName": "Short descriptive name of the behavior",
      "triggerTags": ["tag1", "tag2"],
      "condition": "The exact scenario when the agent should apply this rule",
      "procedure": "Explicit, directive instructions on what to do or avoid to guarantee success next time."
    }
  ]
}`;

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 65000);

        const res = await fetch('/api/gemini/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'gemini-3.1-flash-lite',
                timeoutMs: 30000,
                contents: [{ parts: [{ text: metaPrompt }] }],
                config: {
                    responseMimeType: 'application/json'
                }
            }),
            signal: controller.signal
        }).finally(() => clearTimeout(timeoutId));

        if (!res.ok) return null;
        const resData = await res.json();
        const { extractAndRepairJson, extractNonThoughtText } = await import('../utils/jsonSanitizer.js');
        const rawText = extractNonThoughtText(resData);

        try {
            const analysis = rawText ? extractAndRepairJson(rawText) : {};
            if (analysis.newSkills && Array.isArray(analysis.newSkills)) {
                for (const skill of analysis.newSkills) {
                    const ruleText = `${skill.ruleName || 'Optimization'}: ${skill.condition || ''} -> ${skill.procedure || ''}`.slice(0, 950);
                    const globalSkill = sanitizeForFirestore({
                        ...skill,
                        rule: ruleText,
                        sourceCount: trades.length,
                        confidence: 85,
                        timestamp: Date.now(),
                        userId: user.uid,
                        version: 1,
                    });
                    await addDoc(collection(db, 'learned_rules'), globalSkill);
                }
                return analysis.newSkills;
            }
        } catch (err) {
            console.error("Failed to parse meta-analysis JSON:", err);
        }
        return null;

    } catch (e) {
        console.error("Failed to generate lesson from trade log:", e);
        return null;
    }
};
