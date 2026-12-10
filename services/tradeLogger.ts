import { db, auth, handleFirestoreError, OperationType } from '../firebase';
import { collection, addDoc, doc, updateDoc, getDocs, query, orderBy, limit } from 'firebase/firestore';
import { Trade, SignalData } from '../types';
import { sanitizeForFirestore } from '../utils/firestoreUtils.js';

export interface TradeJournalPayload {
    outcome: Trade['outcome'];
    notes?: string;
    pnl?: number;
    pips?: number;
    entryPrice?: number;
    exitPrice?: number;
    lotSize?: number;
    riskAmount?: number;
}

export const logTrade = async (
    signalData: SignalData,
    outcome: Trade['outcome'] = 'Pending',
    notes: string = '',
    extra?: Partial<TradeJournalPayload>
): Promise<string | null> => {
    const user = auth.currentUser;
    if (!user) {
        console.warn('User not authenticated, skipping trade log.');
        return null;
    }

    const trade: Omit<Trade, 'id'> = {
        uid: user.uid,
        asset: signalData.asset,
        signal: signalData.signal,
        timestamp: Date.now(),
        outcome,
        notes,
        signalData,
        ...(extra?.pnl !== undefined ? { pnl: extra.pnl } : {}),
        ...(extra?.pips !== undefined ? { pips: extra.pips } : {}),
        ...(extra?.entryPrice !== undefined ? { entryPrice: extra.entryPrice } : {}),
        ...(extra?.exitPrice !== undefined ? { exitPrice: extra.exitPrice } : {}),
        ...(extra?.lotSize !== undefined ? { lotSize: extra.lotSize } : {}),
        ...(extra?.riskAmount !== undefined ? { riskAmount: extra.riskAmount } : {}),
        ...(outcome !== 'Pending' ? { journaledAt: Date.now() } : {})
    };

    const sanitizedTrade = sanitizeForFirestore(trade);
    const path = `users/${user.uid}/trades`;

    try {
        const tradesRef = collection(db, 'users', user.uid, 'trades');
        const docRef = await addDoc(tradesRef, sanitizedTrade);
        return docRef.id;
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
    }
};

export const updateTradeOutcome = async (
    tradeId: string,
    outcome: Trade['outcome'],
    notes: string = '',
    extra?: Partial<TradeJournalPayload>
): Promise<void> => {
    const user = auth.currentUser;
    if (!user) {
        console.warn('User not authenticated, skipping trade update.');
        return;
    }

    const path = `users/${user.uid}/trades/${tradeId}`;
    const payload: Record<string, any> = {
        outcome,
        notes,
        journaledAt: Date.now(),
    };

    if (extra) {
        if (extra.pnl !== undefined && !Number.isNaN(extra.pnl)) payload.pnl = extra.pnl;
        if (extra.pips !== undefined && !Number.isNaN(extra.pips)) payload.pips = extra.pips;
        if (extra.entryPrice !== undefined && !Number.isNaN(extra.entryPrice)) payload.entryPrice = extra.entryPrice;
        if (extra.exitPrice !== undefined && !Number.isNaN(extra.exitPrice)) payload.exitPrice = extra.exitPrice;
        if (extra.lotSize !== undefined && !Number.isNaN(extra.lotSize)) payload.lotSize = extra.lotSize;
        if (extra.riskAmount !== undefined && !Number.isNaN(extra.riskAmount)) payload.riskAmount = extra.riskAmount;
    }

    try {
        const tradeRef = doc(db, 'users', user.uid, 'trades', tradeId);
        await updateDoc(tradeRef, sanitizeForFirestore(payload));
    } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
    }
};

export const getTradeHistory = async (): Promise<Trade[]> => {
    const user = auth.currentUser;
    if (!user) {
        console.warn('User not authenticated, returning empty trade history.');
        return [];
    }

    const path = `users/${user.uid}/trades`;
    try {
        const tradesRef = collection(db, 'users', user.uid, 'trades');
        const q = query(tradesRef, orderBy('timestamp', 'desc'), limit(150));
        const querySnapshot = await getDocs(q);

        return querySnapshot.docs.map(docSnap => ({
            id: docSnap.id,
            ...docSnap.data()
        } as Trade));
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
    }
};
