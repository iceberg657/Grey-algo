
import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { Lock, Unlock, ShieldCheck, Activity, Terminal, Eye, EyeOff, Radio } from 'lucide-react';
import { db, auth, handleFirestoreError, OperationType } from '../firebase';
import { collection, getDocs, query, where, orderBy, limit, addDoc, updateDoc, doc, onSnapshot, setDoc, deleteDoc } from 'firebase/firestore';
import { Trade, GlobalStrategy, UserMetadata, Broadcast, AutoMLStrategy, AiCapLimitTier } from '../types';
import { Loader } from './Loader';

interface AdminPanelProps {
    onBack: () => void;
}

export const AdminPanel: React.FC<AdminPanelProps> = ({ onBack }) => {
    const [stats, setStats] = useState<{ totalTrades: number; totalUsers: number }>({ totalTrades: 0, totalUsers: 0 });
    const [recentStrategies, setRecentStrategies] = useState<GlobalStrategy[]>([]);
    const [autoMLStrategies, setAutoMLStrategies] = useState<AutoMLStrategy[]>([]);
    const [users, setUsers] = useState<UserMetadata[]>([]);
    const [systemSettings, setSystemSettings] = useState<{ maintenanceMode: boolean; chatLocked: boolean; sniperLocked: boolean; autoTradeLocked: boolean; chartLocked?: boolean; ctraderLocked?: boolean }>({ maintenanceMode: false, chatLocked: false, sniperLocked: false, autoTradeLocked: false, chartLocked: false, ctraderLocked: false });
    const [previewAccessGranted, setPreviewAccessGranted] = useState<boolean>(false);
    const [isLoading, setIsLoading] = useState(true);
    const [broadcastMsg, setBroadcastMsg] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [activeTab, setActiveTab] = useState<'overview' | 'users' | 'strategies' | 'auto_ml'>('overview');
    const [error, setError] = useState<Error | null>(null);
    const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

    if (error) throw error;

    useEffect(() => {
        // Real-time users listener
        const unsubscribeUsers = onSnapshot(collection(db, 'users'), (snapshot) => {
            const usersData = snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserMetadata));
            setUsers(usersData);
            setStats(prev => ({ ...prev, totalUsers: usersData.length }));
        }, (err) => {
            setIsLoading(false);
            try {
                handleFirestoreError(err, OperationType.LIST, 'users');
            } catch (e) {
                setError(e as Error);
            }
        });

        // Real-time strategies listener
        const unsubscribeStrategies = onSnapshot(query(collection(db, 'global_strategies'), orderBy('timestamp', 'desc'), limit(50)), (snapshot) => {
            setRecentStrategies(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as GlobalStrategy)));
        }, (err) => {
            try {
                handleFirestoreError(err, OperationType.LIST, 'global_strategies');
            } catch (e) {
                setError(e as Error);
            }
        });

        // Real-time Auto ML strategies listener
        const unsubscribeAutoML = onSnapshot(query(collection(db, 'auto_ml_strategies'), orderBy('timestamp', 'desc'), limit(50)), (snapshot) => {
            setAutoMLStrategies(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as AutoMLStrategy)));
        }, (err) => {
            try {
                handleFirestoreError(err, OperationType.LIST, 'auto_ml_strategies');
            } catch (e) {
                setError(e as Error);
            }
        });

        // Real-time system settings listener
        const unsubscribeSettings = onSnapshot(doc(db, 'admin_settings', 'system'), (snapshot) => {
            if (snapshot.exists()) {
                const data = snapshot.data();
                setSystemSettings({
                    maintenanceMode: data.maintenanceMode || false,
                    chatLocked: data.chatLocked || false,
                    sniperLocked: data.sniperLocked || false,
                    autoTradeLocked: data.autoTradeLocked || false,
                    chartLocked: data.chartLocked || false,
                    ctraderLocked: data.ctraderLocked || false
                });
            }
        }, (error) => {
            handleFirestoreError(error, OperationType.GET, 'admin_settings/system');
        });

        // Fetch total trades (anonymized collection group would be better but let's count strategies for now as a proxy or just use a fixed number for demo)
        const fetchStats = async () => {
            try {
                const strategiesSnapshot = await getDocs(collection(db, 'global_strategies'));
                setStats(prev => ({ ...prev, totalTrades: strategiesSnapshot.size * 15 })); // Proxy multiplier
            } catch (error) {
                console.error("Error fetching stats:", error);
            } finally {
                setIsLoading(false);
            }
        };

        fetchStats();

        // Broadcast cleanup listener for Admin Panel
        const qBroadcasts = query(collection(db, 'broadcasts'), where('active', '==', true));
        const unsubscribeBroadcasts = onSnapshot(qBroadcasts, (snapshot) => {
            const now = Date.now();
            snapshot.docs.forEach(async (docSnap) => {
                const data = docSnap.data();
                // Only attempt delete if user is admin and broadcast is older than 1 minute
                if (now - data.timestamp > 60000) {
                    try {
                        // Double check admin status before attempting delete to avoid permission errors
                        const isAdminUser = auth.currentUser?.email === 'ma8138498@gmail.com';
                        if (isAdminUser) {
                            await deleteDoc(doc(db, 'broadcasts', docSnap.id));
                        }
                    } catch (err) {
                        console.error("Admin auto-delete failed:", err);
                    }
                }
            });
        }, (err) => {
            console.error("Broadcasts snapshot error:", err);
        });

        // Periodic cleanup timer for Admin Panel
        const cleanupInterval = setInterval(async () => {
            const now = Date.now();
            const isAdminUser = auth.currentUser?.email === 'ma8138498@gmail.com';
            if (!isAdminUser) return;

            try {
                const q = query(collection(db, 'broadcasts'), where('active', '==', true));
                const snapshot = await getDocs(q);
                snapshot.docs.forEach(async (docSnap) => {
                    const data = docSnap.data();
                    if (now - data.timestamp > 60000) {
                        await deleteDoc(doc(db, 'broadcasts', docSnap.id));
                    }
                });
            } catch (err) {
                // Only log if it's not a permission error we expect for non-admins
                if (err instanceof Error && !err.message.includes('insufficient permissions')) {
                    console.error("Admin periodic cleanup failed:", err);
                }
            }
        }, 10000); // Check every 10 seconds

        return () => {
            unsubscribeUsers();
            unsubscribeStrategies();
            unsubscribeAutoML();
            unsubscribeSettings();
            unsubscribeBroadcasts();
            clearInterval(cleanupInterval);
        };
    }, []);

    const handleUpdateSystemSetting = async (setting: 'maintenanceMode' | 'chatLocked' | 'sniperLocked' | 'autoTradeLocked' | 'chartLocked' | 'ctraderLocked', value: boolean) => {
        const path = 'admin_settings/system';
        try {
            const settingsRef = doc(db, 'admin_settings', 'system');
            
            // Use a promise with timeout to prevent hanging
            const updatePromise = setDoc(settingsRef, {
                [setting]: value,
                updatedAt: Date.now()
            }, { merge: true });

            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error('Connection timeout. Please check your VPN.')), 10000)
            );

            await Promise.race([updatePromise, timeoutPromise]);
            setStatusMsg({ type: 'success', text: `System setting "${setting}" updated to ${value}.` });
            setTimeout(() => setStatusMsg(null), 3000);
        } catch (error: any) {
            console.error('Failed to update system setting:', error);
            setStatusMsg({ type: 'error', text: `Failed to update system setting: ${error.message || 'Unknown error'}` });
            setTimeout(() => setStatusMsg(null), 5000);
            handleFirestoreError(error, OperationType.WRITE, path);
        }
    };

    const handleSendBroadcast = async () => {
        if (!broadcastMsg.trim()) return;
        setIsSending(true);
        const path = 'broadcasts';
        try {
            // 1. Save to Firestore for in-app display with timeout
            const addPromise = addDoc(collection(db, 'broadcasts'), {
                message: broadcastMsg,
                timestamp: Date.now(),
                active: true,
                author: auth.currentUser?.email
            });

            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error('Connection timeout. Please check your VPN.')), 10000)
            );

            await Promise.race([addPromise, timeoutPromise]);

            // 2. Send Push Notification via Server
            try {
                const idToken = await auth.currentUser?.getIdToken();
                const response = await fetch('/api/notifications/broadcast', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
                    },
                    body: JSON.stringify({
                        title: 'GreyAlpha Broadcast',
                        body: broadcastMsg
                    })
                });
                
                const responseData = await response.json();
                console.log('Push notification response:', responseData);
                
                if (!response.ok) {
                    console.warn('Push notification failed:', responseData);
                    const errorMsg = responseData.error || 'Unknown error';
                    const details = responseData.details ? `\nDetails: ${responseData.details}` : '';
                    setStatusMsg({ type: 'error', text: `Broadcast saved, but push notification failed: ${errorMsg}${details}` });
                } else if (responseData.message === 'No tokens found') {
                    setStatusMsg({ type: 'success', text: 'Broadcast saved, but NO push notifications were sent because no users have granted notification permissions yet.' });
                } else if (responseData.response) {
                    const { successCount, failureCount } = responseData.response;
                    if (failureCount > 0) {
                        const reasons = responseData.failedReasons ? `\nReasons: ${responseData.failedReasons.join(', ')}` : '';
                        setStatusMsg({ type: 'success', text: `Broadcast transmitted. Success: ${successCount}, Failed: ${failureCount}.${reasons}\n\n(Dead tokens have been automatically removed from the database)` });
                    } else {
                        setStatusMsg({ type: 'success', text: `Broadcast transmitted successfully to ${successCount} terminals.` });
                    }
                } else {
                    setStatusMsg({ type: 'success', text: 'Broadcast transmitted to all terminals and push notifications sent.' });
                }
            } catch (pError) {
                console.error('Push notification error:', pError);
                setStatusMsg({ type: 'error', text: 'Broadcast saved, but push notification failed to send.' });
            }

            setBroadcastMsg('');
        } catch (error: any) {
            console.error('Broadcast failed:', error);
            setStatusMsg({ type: 'error', text: `Broadcast failed: ${error.message || 'Please check your connection.'}` });
            handleFirestoreError(error, OperationType.CREATE, path);
        } finally {
            setIsSending(false);
            setTimeout(() => setStatusMsg(null), 5000);
        }
    };

    const handleUpdateUserAccess = async (
        userId: string, 
        feature: 'autoTrade' | 'products' | 'sniperLiveTrade' | 'advancedStreaming' | 'charting' | 'premiumUse', 
        status: 'locked' | 'pending' | 'granted'
    ) => {
        const path = `users/${userId}`;
        try {
            const userRef = doc(db, 'users', userId);
            const updatePayload: Record<string, any> = {
                [`access.${feature}`]: status
            };

            await updateDoc(userRef, updatePayload);

            // Send notification if granted
            if (status === 'granted') {
                try {
                    let featureName = 'Premium Products';
                    if (feature === 'autoTrade') featureName = 'Auto Trade';
                    if (feature === 'sniperLiveTrade') featureName = 'Sniper Live Trade';
                    if (feature === 'advancedStreaming') featureName = 'cTrader Live & Level 2 Streaming';
                    if (feature === 'charting') featureName = 'Charting Terminal Page';
                    if (feature === 'premiumUse') featureName = 'Premium Use';

                    const idToken = await auth.currentUser?.getIdToken();
                    const response = await fetch('/api/notifications/broadcast', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
                        },
                        body: JSON.stringify({
                            title: 'Access Granted!',
                            body: `Your access to ${featureName} has been approved.`,
                            targetUserId: userId
                        })
                    });
                    const responseData = await response.json();
                    if (responseData.message === 'No tokens found') {
                        console.warn(`Could not send push notification to user ${userId} because they haven't granted permissions.`);
                    }
                } catch (e) {
                    console.error('Failed to send access notification:', e);
                }
            }
        } catch (error) {
            handleFirestoreError(error, OperationType.UPDATE, path);
        }
    };

    const handleUpdateAiCapLimit = async (userId: string, tier: AiCapLimitTier) => {
        const path = `users/${userId}`;
        try {
            const userRef = doc(db, 'users', userId);
            await updateDoc(userRef, {
                'access.aiCapLimit': tier,
                updatedAt: Date.now()
            });

            const label =
                tier === 'unlimited'
                    ? 'Access (Unlimited requests/day)'
                    : tier === 'free_trial'
                      ? 'Free Trial (2 requests/day)'
                      : 'Locked (1 request/day)';

            setStatusMsg({ type: 'success', text: `Updated user AI Cap Limit to ${label}.` });
            setTimeout(() => setStatusMsg(null), 3500);

            if (tier === 'free_trial' || tier === 'unlimited') {
                try {
                    const idToken = await auth.currentUser?.getIdToken();
                    await fetch('/api/notifications/broadcast', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
                        },
                        body: JSON.stringify({
                            title: 'AI Quota Updated!',
                            body: `Your daily AI limit has been updated to ${label}.`,
                            targetUserId: userId
                        })
                    });
                } catch (e) {
                    console.error('Failed to send AI cap notification:', e);
                }
            }
        } catch (error) {
            handleFirestoreError(error, OperationType.UPDATE, path);
        }
    };

    const handleRevokeUser = async (userId: string, isRevoked: boolean) => {
        const path = `users/${userId}`;
        try {
            const userRef = doc(db, 'users', userId);
            await updateDoc(userRef, { isRevoked });
        } catch (error) {
            handleFirestoreError(error, OperationType.UPDATE, path);
        }
    };

    const handleDeleteStrategy = async (strategyId: string) => {
        const path = `global_strategies/${strategyId}`;
        try {
            await deleteDoc(doc(db, 'global_strategies', strategyId));
            setDeleteConfirmId(null);
        } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, path);
        }
    };

    const handleActivateStrategy = async (strategyId: string) => {
        try {
            const idToken = await auth.currentUser?.getIdToken();
            const response = await fetch('/api/admin/activate-strategy', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
                },
                body: JSON.stringify({ strategyId })
            });
            if (!response.ok) {
                const data = await response.json();
                throw new Error(data.error || 'Failed to activate strategy');
            }
            setStatusMsg({ type: 'success', text: 'Strategy activated successfully! It will be used for the next analysis.' });
            setTimeout(() => setStatusMsg(null), 3000);
        } catch (error) {
            console.error('Activation error:', error);
            setStatusMsg({ type: 'error', text: error instanceof Error ? error.message : 'Failed to activate strategy' });
            setTimeout(() => setStatusMsg(null), 5000);
        }
    };

    const handleDeleteAutoMLStrategy = async (strategyId: string) => {
        const path = `auto_ml_strategies/${strategyId}`;
        try {
            await deleteDoc(doc(db, 'auto_ml_strategies', strategyId));
            setDeleteConfirmId(null);
        } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, path);
        }
    };

    if (isLoading) return <div className="flex items-center justify-center h-screen bg-slate-950"><Loader /></div>;

    return (
        <div className="min-h-screen bg-slate-50/15 dark:bg-[#070b14]/50 text-slate-900 dark:text-slate-100 p-4 md:p-8 backdrop-blur-xl">
            <div className="w-full max-w-7xl mx-auto lg:px-4">
                {statusMsg && (
                    <motion.div 
                        initial={{ opacity: 0, y: -20 }}
                        animate={{ opacity: 1, y: 0 }}
                        className={`mb-6 p-4 rounded-2xl border ${statusMsg.type === 'success' ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500' : 'bg-rose-500/10 border-rose-500/30 text-rose-500'} text-sm font-bold flex justify-between items-center`}
                    >
                        <span>{statusMsg.text}</span>
                        <button onClick={() => setStatusMsg(null)} className="opacity-50 hover:opacity-100">✕</button>
                    </motion.div>
                )}
                <header className="flex flex-col md:flex-row justify-between items-start md:items-center mb-12 gap-6">
                    <div>
                        <h1 className="text-4xl font-black uppercase tracking-tighter italic text-green-600 dark:text-green-400">
                            Command Center
                        </h1>
                        <p className="text-xs font-bold opacity-50 uppercase tracking-[0.3em] mt-1">
                            Neural Network Oversight // {auth.currentUser?.email}
                        </p>
                    </div>
                    <div className="flex gap-3">
                        <div className="flex bg-slate-200 dark:bg-white/5 p-1 rounded-xl">
                            {(['overview', 'users', 'strategies', 'auto_ml'] as const).map(tab => (
                                <button
                                    key={tab}
                                    onClick={() => setActiveTab(tab)}
                                    className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${
                                        activeTab === tab 
                                            ? 'bg-white dark:bg-green-500 text-slate-900 dark:text-white shadow-lg' 
                                            : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                                    }`}
                                >
                                    {tab === 'auto_ml' ? 'Auto ML' : tab}
                                </button>
                            ))}
                        </div>
                        <button 
                            onClick={onBack}
                            className="px-6 py-2 bg-slate-900 dark:bg-white text-white dark:text-slate-900 rounded-xl text-xs font-black uppercase tracking-widest hover:scale-105 transition-all"
                        >
                            Exit
                        </button>
                    </div>
                </header>

                {activeTab === 'overview' && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
                            <div className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-xl">
                                <h3 className="text-[10px] font-black uppercase tracking-widest opacity-50 mb-4">Total Analysis Engine Cycles</h3>
                                <p className="text-5xl font-black text-green-500 tracking-tighter">{stats?.totalTrades}</p>
                            </div>
                            <div className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-xl">
                                <h3 className="text-[10px] font-black uppercase tracking-widest opacity-50 mb-4">Active Neural Links</h3>
                                <p className="text-5xl font-black text-blue-500 tracking-tighter">{stats?.totalUsers}</p>
                            </div>
                            <div className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-xl">
                                <h3 className="text-[10px] font-black uppercase tracking-widest opacity-50 mb-4">Network Integrity</h3>
                                <p className="text-5xl font-black text-emerald-500 tracking-tighter">99.9%</p>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                            <section className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl">
                                <h2 className="text-xl font-black uppercase tracking-widest mb-8 flex items-center gap-3">
                                    <span className="w-3 h-3 bg-red-500 rounded-full animate-pulse"></span>
                                    Global Broadcast
                                </h2>
                                <textarea 
                                    value={broadcastMsg}
                                    onChange={(e) => setBroadcastMsg(e.target.value)}
                                    placeholder="Enter system-wide message..."
                                    className="w-full h-40 bg-slate-100 dark:bg-black/40 border border-slate-200 dark:border-white/10 rounded-2xl p-6 text-sm focus:outline-none focus:ring-2 focus:ring-green-500/50 mb-6 resize-none"
                                />
                                <button 
                                    onClick={handleSendBroadcast}
                                    disabled={isSending || !broadcastMsg.trim()}
                                    className="w-full py-5 bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-black uppercase tracking-widest rounded-2xl transition-all shadow-lg hover:shadow-green-500/30"
                                >
                                    {isSending ? 'Transmitting...' : 'Initiate Neural Broadcast'}
                                </button>
                            </section>

                            <section className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl">
                                <h2 className="text-xl font-black uppercase tracking-widest mb-8">System Control</h2>
                                <div className="space-y-6">
                                    <div className="flex items-center justify-between p-4 bg-slate-100 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5">
                                        <div>
                                            <h4 className="text-sm font-black uppercase tracking-widest">Maintenance Mode</h4>
                                            <p className="text-[10px] opacity-50 uppercase tracking-widest mt-1">Lock entire application</p>
                                        </div>
                                        <button 
                                            onClick={() => handleUpdateSystemSetting('maintenanceMode', !systemSettings.maintenanceMode)}
                                            className={`w-14 h-8 rounded-full transition-all relative ${systemSettings.maintenanceMode ? 'bg-red-500' : 'bg-slate-300 dark:bg-white/10'}`}
                                        >
                                            <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${systemSettings.maintenanceMode ? 'left-7' : 'left-1'}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between p-4 bg-slate-100 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5">
                                        <div>
                                            <h4 className="text-sm font-black uppercase tracking-widest">Neural Chat Lock</h4>
                                            <p className="text-[10px] opacity-50 uppercase tracking-widest mt-1">Disable AI Chat interface</p>
                                        </div>
                                        <button 
                                            onClick={() => handleUpdateSystemSetting('chatLocked', !systemSettings.chatLocked)}
                                            className={`w-14 h-8 rounded-full transition-all relative ${systemSettings.chatLocked ? 'bg-orange-500' : 'bg-slate-300 dark:bg-white/10'}`}
                                        >
                                            <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${systemSettings.chatLocked ? 'left-7' : 'left-1'}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between p-4 bg-slate-100 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5">
                                        <div>
                                            <h4 className="text-sm font-black uppercase tracking-widest">Auto Trade Lock</h4>
                                            <p className="text-[10px] opacity-50 uppercase tracking-widest mt-1">Disable Auto Trade Terminal</p>
                                        </div>
                                        <button 
                                            onClick={() => handleUpdateSystemSetting('autoTradeLocked', !systemSettings.autoTradeLocked)}
                                            className={`w-14 h-8 rounded-full transition-all relative ${systemSettings.autoTradeLocked ? 'bg-indigo-500' : 'bg-slate-300 dark:bg-white/10'}`}
                                        >
                                            <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${systemSettings.autoTradeLocked ? 'left-7' : 'left-1'}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between p-4 bg-slate-100 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5">
                                        <div>
                                            <h4 className="text-sm font-black uppercase tracking-widest">Sniper Engine Lock</h4>
                                            <p className="text-[10px] opacity-50 uppercase tracking-widest mt-1">Disable Sniper Live Trade</p>
                                        </div>
                                        <button 
                                            onClick={() => handleUpdateSystemSetting('sniperLocked', !systemSettings.sniperLocked)}
                                            className={`w-14 h-8 rounded-full transition-all relative ${systemSettings.sniperLocked ? 'bg-rose-500' : 'bg-slate-300 dark:bg-white/10'}`}
                                        >
                                            <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${systemSettings.sniperLocked ? 'left-7' : 'left-1'}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between p-4 bg-slate-100 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5">
                                        <div>
                                            <h4 className="text-sm font-black uppercase tracking-widest">Charting Page Lock</h4>
                                            <p className="text-[10px] opacity-50 uppercase tracking-widest mt-1">Lock Charting Terminal page globally</p>
                                        </div>
                                        <button 
                                            onClick={() => handleUpdateSystemSetting('chartLocked', !systemSettings.chartLocked)}
                                            className={`w-14 h-8 rounded-full transition-all relative ${systemSettings.chartLocked ? 'bg-amber-500' : 'bg-slate-300 dark:bg-white/10'}`}
                                        >
                                            <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${systemSettings.chartLocked ? 'left-7' : 'left-1'}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between p-4 bg-slate-100 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5">
                                        <div>
                                            <h4 className="text-sm font-black uppercase tracking-widest">cTrader Streaming Lock</h4>
                                            <p className="text-[10px] opacity-50 uppercase tracking-widest mt-1">Lock cTrader Level 2 & Live Feed globally</p>
                                        </div>
                                        <button 
                                            onClick={() => handleUpdateSystemSetting('ctraderLocked', !systemSettings.ctraderLocked)}
                                            className={`w-14 h-8 rounded-full transition-all relative ${systemSettings.ctraderLocked ? 'bg-cyan-500' : 'bg-slate-300 dark:bg-white/10'}`}
                                        >
                                            <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${systemSettings.ctraderLocked ? 'left-7' : 'left-1'}`} />
                                        </button>
                                    </div>
                                </div>
                            </section>

                            <section className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl">
                                <h2 className="text-xl font-black uppercase tracking-widest mb-8">Recent Strategies</h2>
                                <div className="space-y-4 max-h-[400px] overflow-y-auto pr-2 custom-scrollbar">
                                    {recentStrategies.map((strat, idx) => (
                                        <div key={strat.id || idx} className="p-5 bg-slate-50 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5 group hover:border-green-500/30 transition-all">
                                            <div className="flex justify-between items-start mb-3">
                                                <span className="px-2 py-1 bg-green-500/10 text-green-500 text-[9px] font-black uppercase tracking-widest rounded-md">
                                                    Confidence: {strat.confidence}%
                                                </span>
                                                <span className="text-[10px] opacity-40 font-mono">
                                                    {new Date(strat.timestamp).toLocaleTimeString()}
                                                </span>
                                            </div>
                                            <p className="text-sm font-medium leading-relaxed italic opacity-80">"{strat.rule}"</p>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        </div>

                        {/* cTrader Advanced Streaming & Charting Access Gateway with Blurred Lock View */}
                        <div className="mt-8 bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl relative overflow-hidden">
                            <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="p-3 bg-blue-500/10 text-blue-500 rounded-2xl">
                                        <Radio className="w-5 h-5 animate-pulse" />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-black uppercase tracking-widest flex items-center gap-2">
                                            <span>cTrader Streaming & Charting Gateway</span>
                                            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-500 font-bold">
                                                Independent Locks
                                            </span>
                                        </h3>
                                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                            Institutional Open API Level 2 Orderbook, Live Trendbars, and Native Charting Terminal Access
                                        </p>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Access Simulator:</span>
                                    <button
                                        type="button"
                                        onClick={() => setPreviewAccessGranted((prev) => !prev)}
                                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                                            previewAccessGranted
                                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                                                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                                        }`}
                                    >
                                        {previewAccessGranted ? <Unlock size={14} /> : <Lock size={14} />}
                                        <span>{previewAccessGranted ? 'Access Granted (Live)' : 'Access Locked (Blurred)'}</span>
                                    </button>
                                </div>
                            </div>

                            <div className="relative">
                                {/* Blurred Lock Screen if Access is not granted */}
                                {!previewAccessGranted && (
                                    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/60 dark:bg-slate-950/70 backdrop-blur-md rounded-2xl border border-amber-500/30 p-8 text-center animate-in fade-in duration-200">
                                        <div className="w-12 h-12 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center mb-3 shadow-lg">
                                            <Lock size={22} />
                                        </div>
                                        <h4 className="text-sm font-black uppercase tracking-widest text-slate-900 dark:text-white mb-1">
                                            cTrader Streaming & Charting Restricted
                                        </h4>
                                        <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md leading-relaxed mb-4">
                                            cTrader Streaming and the Charting Page now have separate locks. Grant <strong>cTrader Streaming</strong> and/or <strong>Charting Page</strong> independently in the Users tab to unlock either capability.
                                        </p>
                                        <button
                                            type="button"
                                            onClick={() => setPreviewAccessGranted(true)}
                                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-all shadow-md cursor-pointer"
                                        >
                                            <Unlock size={14} />
                                            <span>Simulate Unlocking Access</span>
                                        </button>
                                    </div>
                                )}

                                {/* Content: Blurred when access is locked, clear when granted */}
                                <div className={`grid grid-cols-1 md:grid-cols-3 gap-4 transition-all duration-300 ${!previewAccessGranted ? 'filter blur-[4px] opacity-40 select-none pointer-events-none' : ''}`}>
                                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5">
                                        <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1">Feed Status</div>
                                        <div className="text-sm font-bold text-emerald-500 flex items-center gap-1.5 font-mono">
                                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                                            <span>cTrader Open API Connected</span>
                                        </div>
                                        <div className="text-[10px] text-slate-400 mt-2">Latency: ~18ms TLS WebSocket</div>
                                    </div>

                                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5">
                                        <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1">Level 2 Depth of Market</div>
                                        <div className="text-sm font-bold text-slate-800 dark:text-white font-mono">
                                            Aggregated Order Book Active
                                        </div>
                                        <div className="text-[10px] text-slate-400 mt-2">ProtoOASubscribeDepthReq: 10 Bids / 10 Asks</div>
                                    </div>

                                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5">
                                        <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1">Native Chart Terminal</div>
                                        <div className="text-sm font-bold text-blue-500 font-mono">
                                            TradingView Lightweight Charts
                                        </div>
                                        <div className="text-[10px] text-slate-400 mt-2">Synchronized with Gemini 4 Live Vision</div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </motion.div>
                )}

                {activeTab === 'users' && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
                        <div className="bg-white dark:bg-slate-900/50 p-5 rounded-3xl border border-slate-200 dark:border-white/10 shadow-xl flex flex-wrap items-center justify-between gap-4">
                            <div>
                                <h3 className="text-xs font-black uppercase tracking-widest text-slate-800 dark:text-white">
                                    AI Cap Limit Tiers
                                </h3>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    Control daily per-service AI request limits across Charting, Sniper Live, Setups, and Chat.
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-wider">
                                <span className="px-3 py-1.5 rounded-xl bg-rose-500/10 text-rose-500 border border-rose-500/20">
                                    Locked: 1 Req / Day ({users.filter(u => u.role !== 'admin' && (u.access?.aiCapLimit || 'locked') === 'locked').length})
                                </span>
                                <span className="px-3 py-1.5 rounded-xl bg-amber-500/10 text-amber-500 border border-amber-500/20">
                                    Free Trial: 2 Req / Day ({users.filter(u => u.role !== 'admin' && u.access?.aiCapLimit === 'free_trial').length})
                                </span>
                                <span className="px-3 py-1.5 rounded-xl bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                                    Access: Unlimited ({users.filter(u => u.role === 'admin' || u.access?.aiCapLimit === 'unlimited').length})
                                </span>
                            </div>
                        </div>

                        <div className="bg-white dark:bg-slate-900/50 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl overflow-hidden">
                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-100 dark:bg-white/5">
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">User Entity</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Analysis Count</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Auto Trade</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Products</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Sniper Live</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">cTrader Streaming</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Charting Page</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">AI Cap Limit</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Status</th>
                                        <th className="p-6 text-[10px] font-black uppercase tracking-widest opacity-50">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                                    {users.map(user => {
                                        const effectiveAiCap: AiCapLimitTier = user.role === 'admin' ? 'unlimited' : (user.access?.aiCapLimit || 'locked');
                                        const aiToday = user.dailyAiUsage?.totalRequests || 0;
                                        const ctraderAccess = user.access?.advancedStreaming ?? user.access?.premiumUse ?? 'locked';
                                        const chartingAccess = user.access?.charting ?? user.access?.premiumUse ?? 'locked';
                                        return (
    <tr key={user.uid} className="hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors">
        <td className="p-6">
            <div className="flex flex-col">
                <span className="text-sm font-bold">{user.email}</span>
                <span className="text-[10px] opacity-40 font-mono">{user.uid}</span>
            </div>
        </td>
        <td className="p-6">
            <span className="font-mono text-sm">{user.analysisCount || 0}</span>
        </td>
        <td className="p-6">
            <select 
                value={user.access?.autoTrade || 'locked'}
                onChange={(e) => handleUpdateUserAccess(user.uid, 'autoTrade', e.target.value as any)}
                className="bg-slate-100 dark:bg-white/5 border-none rounded-lg text-[10px] font-bold p-2 focus:ring-2 focus:ring-green-500/50"
            >
                <option value="locked">LOCKED</option>
                <option value="pending">PENDING</option>
                <option value="granted">GRANTED</option>
            </select>
        </td>
        <td className="p-6">
            <select 
                value={user.access?.products || 'locked'}
                onChange={(e) => handleUpdateUserAccess(user.uid, 'products', e.target.value as any)}
                className="bg-slate-100 dark:bg-white/5 border-none rounded-lg text-[10px] font-bold p-2 focus:ring-2 focus:ring-green-500/50"
            >
                <option value="locked">LOCKED</option>
                <option value="pending">PENDING</option>
                <option value="granted">GRANTED</option>
            </select>
        </td>
        <td className="p-6">
            <select 
                value={user.access?.sniperLiveTrade || 'locked'}
                onChange={(e) => handleUpdateUserAccess(user.uid, 'sniperLiveTrade', e.target.value as any)}
                className="bg-slate-100 dark:bg-white/5 border-none rounded-lg text-[10px] font-bold p-2 focus:ring-2 focus:ring-green-500/50"
            >
                <option value="locked">LOCKED</option>
                <option value="pending">PENDING</option>
                <option value="granted">GRANTED</option>
            </select>
        </td>
        <td className="p-6">
            <div className="flex flex-col gap-1">
                <select 
                    value={ctraderAccess}
                    onChange={(e) => handleUpdateUserAccess(user.uid, 'advancedStreaming', e.target.value as any)}
                    className="bg-slate-100 dark:bg-white/5 border-none rounded-lg text-[10px] font-bold p-2 focus:ring-2 focus:ring-cyan-500/50 cursor-pointer"
                >
                    <option value="locked">LOCKED 🔒</option>
                    <option value="pending">PENDING ⏳</option>
                    <option value="granted">GRANTED ✅</option>
                </select>
                <span className="text-[8px] font-mono text-slate-400">cTrader L2 & Stream</span>
            </div>
        </td>
        <td className="p-6">
            <div className="flex flex-col gap-1">
                <select 
                    value={chartingAccess}
                    onChange={(e) => handleUpdateUserAccess(user.uid, 'charting', e.target.value as any)}
                    className="bg-slate-100 dark:bg-white/5 border-none rounded-lg text-[10px] font-bold p-2 focus:ring-2 focus:ring-blue-500/50 cursor-pointer"
                >
                    <option value="locked">LOCKED 🔒</option>
                    <option value="pending">PENDING ⏳</option>
                    <option value="granted">GRANTED ✅</option>
                </select>
                <span className="text-[8px] font-mono text-slate-400">Chart Terminal</span>
            </div>
        </td>
        <td className="p-6">
            <div className="flex flex-col gap-1">
                <select
                    value={effectiveAiCap}
                    disabled={user.role === 'admin'}
                    onChange={(e) => handleUpdateAiCapLimit(user.uid, e.target.value as AiCapLimitTier)}
                    className={`border-none rounded-lg text-[10px] font-bold p-2 focus:ring-2 cursor-pointer ${
                        effectiveAiCap === 'unlimited'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 focus:ring-emerald-500/50'
                            : effectiveAiCap === 'free_trial'
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 focus:ring-amber-500/50'
                              : 'bg-slate-100 dark:bg-white/5 focus:ring-rose-500/50'
                    }`}
                >
                    <option value="locked">LOCKED 🔒 (1 Req/Day)</option>
                    <option value="free_trial">FREE TRIAL ⏳ (2 Req/Day)</option>
                    <option value="unlimited">ACCESS ✅ (Unlimited)</option>
                </select>
                <span className="text-[8px] font-mono text-slate-400">
                    {user.role === 'admin'
                        ? 'Admin Exempt'
                        : `${effectiveAiCap === 'unlimited' ? 'Unlimited' : effectiveAiCap === 'free_trial' ? '2/day max' : '1/day max'}${user.dailyAiUsage?.date ? ` · ${aiToday} used (${user.dailyAiUsage.date})` : ''}`}
                </span>
            </div>
        </td>
        <td className="p-6">
            <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${
                user.isRevoked 
                    ? 'bg-red-500/10 text-red-500' 
                    : 'bg-green-500/10 text-green-500'
            }`}>
                {user.isRevoked ? 'REVOKED' : 'ACTIVE'}
            </span>
        </td>
        <td className="p-6">
            <button 
                onClick={() => handleRevokeUser(user.uid, !user.isRevoked)}
                className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${
                    user.isRevoked 
                        ? 'bg-green-500/10 text-green-500 hover:bg-green-500/20' 
                        : 'bg-red-500/10 text-red-500 hover:bg-red-500/20'
                }`}
            >
                {user.isRevoked ? 'RESTORE' : 'REVOKE'}
            </button>
        </td>
    </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        </div>
                    </motion.div>
                )}

                {activeTab === 'strategies' && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
                        <div className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl">
                            <h2 className="text-xl font-black uppercase tracking-widest mb-8">Learned Neural Strategies</h2>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                {recentStrategies.map((strat) => (
                                    <div key={strat.id} className="p-6 bg-slate-50 dark:bg-white/5 rounded-2xl border border-slate-200 dark:border-white/5 flex flex-col justify-between">
                                        <div>
                                            <div className="flex justify-between items-start mb-4">
                                                <div className="flex gap-2">
                                                    <span className="px-2 py-1 bg-green-500/10 text-green-500 text-[9px] font-black uppercase tracking-widest rounded-md">
                                                        Confidence: {strat.confidence}%
                                                    </span>
                                                    <span className="px-2 py-1 bg-blue-500/10 text-blue-500 text-[9px] font-black uppercase tracking-widest rounded-md">
                                                        Sources: {strat.sourceCount}
                                                    </span>
                                                </div>
                                                <span className="text-[10px] opacity-40 font-mono">
                                                    {new Date(strat.timestamp).toLocaleDateString()}
                                                </span>
                                            </div>
                                            <p className="text-sm font-medium leading-relaxed italic opacity-90 mb-6">
                                                "{strat.rule}"
                                            </p>
                                        </div>
                                        <div className="flex justify-end">
                                            {deleteConfirmId === strat.id ? (
                                                <div className="flex gap-2">
                                                    <button 
                                                        onClick={() => strat.id && handleDeleteStrategy(strat.id)} 
                                                        className="px-4 py-2 bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-widest animate-pulse"
                                                    >
                                                        Confirm Purge
                                                    </button>
                                                    <button 
                                                        onClick={() => setDeleteConfirmId(null)} 
                                                        className="px-4 py-2 bg-slate-200 dark:bg-slate-700 rounded-xl text-[9px] font-black uppercase tracking-widest"
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            ) : (
                                                <button 
                                                    onClick={() => setDeleteConfirmId(strat.id || null)}
                                                    className="px-4 py-2 bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white rounded-xl text-[9px] font-black uppercase tracking-widest transition-all"
                                                >
                                                    Purge Strategy
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                                {recentStrategies.length === 0 && (
                                    <div className="col-span-full py-20 text-center opacity-40">
                                        <p className="text-xs font-black uppercase tracking-widest">No strategies learned yet.</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    </motion.div>
                )}

                {activeTab === 'auto_ml' && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
                        <div className="bg-white dark:bg-slate-900/50 p-8 rounded-3xl border border-slate-200 dark:border-white/10 shadow-2xl">
                            <h2 className="text-xl font-black uppercase tracking-widest mb-8 flex items-center gap-3">
                                <span className="w-3 h-3 bg-blue-500 rounded-full animate-pulse"></span>
                                Auto ML Strategies
                            </h2>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                {autoMLStrategies.map((strat) => (
                                    <div key={strat.id} className={`p-6 bg-slate-50 dark:bg-white/5 rounded-2xl border transition-all flex flex-col justify-between ${
                                        strat.isActive 
                                            ? 'border-green-500 shadow-[0_0_20px_rgba(34,197,94,0.1)]' 
                                            : 'border-slate-200 dark:border-white/5'
                                    }`}>
                                        <div>
                                            <div className="flex justify-between items-start mb-4">
                                                <div className="flex flex-col gap-1">
                                                    <h3 className="text-sm font-black uppercase tracking-widest">{strat.name}</h3>
                                                    <div className="flex gap-2">
                                                        <span className="px-2 py-1 bg-green-500/10 text-green-500 text-[9px] font-black uppercase tracking-widest rounded-md">
                                                            Confidence: {strat.performance}%
                                                        </span>
                                                        {strat.isActive && (
                                                            <span className="px-2 py-1 bg-green-500 text-white text-[9px] font-black uppercase tracking-widest rounded-md animate-pulse">
                                                                ACTIVE
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <span className="text-[10px] opacity-40 font-mono">
                                                    {new Date(strat.timestamp).toLocaleDateString()}
                                                </span>
                                            </div>
                                            <p className="text-xs opacity-60 mb-4 line-clamp-2">{strat.description}</p>
                                            <div className="bg-black/20 p-4 rounded-xl mb-6">
                                                <p className="text-[10px] font-mono opacity-80 whitespace-pre-wrap leading-relaxed">
                                                    {strat.rules}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex justify-between items-center">
                                            {deleteConfirmId === strat.id ? (
                                                <div className="flex gap-2">
                                                    <button 
                                                        onClick={() => handleDeleteAutoMLStrategy(strat.id)} 
                                                        className="px-4 py-2 bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-widest animate-pulse"
                                                    >
                                                        Confirm Purge
                                                    </button>
                                                    <button 
                                                        onClick={() => setDeleteConfirmId(null)} 
                                                        className="px-4 py-2 bg-slate-200 dark:bg-slate-700 rounded-xl text-[9px] font-black uppercase tracking-widest"
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            ) : (
                                                <button 
                                                    onClick={() => setDeleteConfirmId(strat.id)}
                                                    className="px-4 py-2 text-red-500 hover:text-red-400 text-[9px] font-black uppercase tracking-widest transition-all"
                                                >
                                                    Purge
                                                </button>
                                            )}
                                            {!strat.isActive && (
                                                <button 
                                                    onClick={() => handleActivateStrategy(strat.id)}
                                                    className="px-6 py-2 bg-green-600 hover:bg-green-500 text-white rounded-xl text-[9px] font-black uppercase tracking-widest transition-all shadow-lg hover:shadow-green-500/30"
                                                >
                                                    Activate Strategy
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                                {autoMLStrategies.length === 0 && (
                                    <div className="col-span-full py-20 text-center opacity-40">
                                        <p className="text-xs font-black uppercase tracking-widest">No Auto ML strategies learned yet.</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    </motion.div>
                )}
            </div>
        </div>
    );
};
