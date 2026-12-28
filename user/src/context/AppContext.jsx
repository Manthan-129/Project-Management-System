import { createContext, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../api/axiosInstance.js';
import {
    connectSocket,
    disconnectSocket,
    getSocket,
    subscribeToSocket,
} from '../api/socket.js';
import { SOCKET_EVENTS } from '../api/socketEvents.js';

// The context is intentionally exported alongside the provider for existing consumers.
// eslint-disable-next-line react-refresh/only-export-components
export const AppContext = createContext();

export const AppContextProvider = (props) => {
    const navigate = useNavigate();
    const [user, setUser] = useState(null);
    const [notifications, setNotifications] = useState([]);
    const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
    const [token, setToken] = useState(localStorage.getItem('token') || '');
    const socket = useSyncExternalStore(subscribeToSocket, getSocket, () => null);

    const authHeaders = useMemo(() => {
        return token ? { Authorization: `Bearer ${token}` } : {};
    }, [token]);

    useEffect(() => {
        if (typeof window === 'undefined') return;

        const root = document.documentElement;
        const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

        const applyTheme = () => {
            const savedTheme = localStorage.getItem('theme') || 'system';
            const resolvedTheme = savedTheme === 'system'
                ? (mediaQuery.matches ? 'dark' : 'light')
                : savedTheme;

            root.classList.toggle('dark', resolvedTheme === 'dark');
            root.setAttribute('data-theme', resolvedTheme);
        };

        const handleStorageChange = (event) => {
            if (!event.key || event.key === 'theme') {
                applyTheme();
            }
        };

        applyTheme();
        window.addEventListener('storage', handleStorageChange);

        if (mediaQuery.addEventListener) {
            mediaQuery.addEventListener('change', applyTheme);
        } else {
            mediaQuery.addListener(applyTheme);
        }

        return () => {
            window.removeEventListener('storage', handleStorageChange);
            if (mediaQuery.removeEventListener) {
                mediaQuery.removeEventListener('change', applyTheme);
            } else {
                mediaQuery.removeListener(applyTheme);
            }
        };
    }, []);

    useEffect(() => {
        if (token) {
            localStorage.setItem('token', token);
            connectSocket(token);
            return;
        }

        localStorage.removeItem('token');
        disconnectSocket();
    }, [token]);

    const logout = useCallback(async () => {
        setUser(null);
        setToken('');
        setNotifications([]);
        setUnreadNotificationsCount(0);
        disconnectSocket();
        navigate('/');
    }, [navigate]);

    const ensureAuthenticated = useCallback((options = {}) => {
        const { redirectTo = '/login', showToast = true } = options;

        if (!token) {
            if (showToast) {
                toast.error('Session expired. Please login again.');
            }
            navigate(redirectTo);
            return false;
        }

        return true;
    }, [token, navigate]);

    const fetchCurrentUser = useCallback(async () => {
        if (!token) {
            return;
        }

        try {
            const { data } = await api.get('/auth/user-info', {
                headers: authHeaders,
            });

            if (data?.success && data?.user) {
                setUser(data.user);
                return;
            }

            setUser(null);
        } catch (error) {
            if (error?.response?.status === 401) {
                await logout();
                return;
            }

            setUser(null);
        }
    }, [token, authHeaders, logout]);

    const updateProfile = async (profileData) => {
        try {
            const isFormData = typeof FormData !== 'undefined' && profileData instanceof FormData;
            const headers = { ...authHeaders };

            if (isFormData) {
                headers['Content-Type'] = 'multipart/form-data';
            }

            const { data } = await api.put('/settings/update-profile', profileData, { headers });

            if (data?.success && data?.user) {
                setUser(data.user);
            }

            return data;
        } catch (error) {
            if (error?.response?.status === 401) {
                await logout();
            }
            throw error;
        }
    };

    const syncNotificationsResponse = (data) => {
        setNotifications(data?.notifications || []);
        setUnreadNotificationsCount(data?.unreadCount || 0);
    };

    const fetchNotifications = useCallback(async () => {
        if (!token) return;

        try {
            const { data } = await api.get('/notifications/my-notifications', {
                headers: authHeaders,
            });

            if (data?.success) {
                syncNotificationsResponse(data);
            }
        } catch (error) {
            if (error?.response?.status === 401) {
                await logout();
            }
        }
    }, [token, authHeaders, logout]);

    useEffect(() => {
        if (!token) return undefined;

        let cancelled = false;
        const loadInitialData = async () => {
            const [userResult, notificationsResult] = await Promise.allSettled([
                api.get('/auth/user-info', { headers: authHeaders }),
                api.get('/notifications/my-notifications', { headers: authHeaders }),
            ]);
            if (cancelled) return;

            if (
                userResult.status === 'rejected' &&
                userResult.reason?.response?.status === 401
            ) {
                await logout();
                return;
            }

            const userData = userResult.status === 'fulfilled' ? userResult.value.data : null;
            setUser(userData?.success && userData.user ? userData.user : null);

            if (
                notificationsResult.status === 'rejected' &&
                notificationsResult.reason?.response?.status === 401
            ) {
                await logout();
                return;
            }

            const notificationData =
                notificationsResult.status === 'fulfilled'
                    ? notificationsResult.value.data
                    : null;
            if (notificationData?.success) {
                syncNotificationsResponse(notificationData);
            }
        };

        loadInitialData();
        return () => {
            cancelled = true;
        };
    }, [token, authHeaders, logout]);

    // Setup global socket event listeners for notifications, friend requests, and invites
    useEffect(() => {
        if (!socket) return;

        const handleNotificationReceived = (notification) => {
            if (!notification) return;
            setNotifications((prev) => [notification, ...prev]);
            setUnreadNotificationsCount((prev) => prev + 1);
            toast.info(`${notification.title}: ${notification.message}`, {
                autoClose: 4000,
            });
        };

        const handleFriendRequestReceived = (invite) => {
            toast.info(`Friend request received from ${invite?.sender?.firstName || 'a user'}.`, {
                autoClose: 4000,
            });
        };

        const handleTeamInvitationReceived = (invitation) => {
            toast.info(`Team invitation received for ${invitation?.team?.name || 'a team'}.`, {
                autoClose: 4000,
            });
        };

        const handleNotificationMarkedRead = (payload) => {
            if (!payload?.notificationId) return;
            setNotifications((prev) =>
                prev.map((n) => (n._id === payload.notificationId ? { ...n, isRead: true } : n))
            );
            setUnreadNotificationsCount((prev) => Math.max(0, prev - 1));
        };

        const handleAllNotificationsMarkedRead = () => {
            setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
            setUnreadNotificationsCount(0);
        };

        socket.on(SOCKET_EVENTS.NOTIFICATION_RECEIVED, handleNotificationReceived);
        socket.on(SOCKET_EVENTS.NOTIFICATION_MARKED_READ, handleNotificationMarkedRead);
        socket.on(SOCKET_EVENTS.NOTIFICATION_ALL_MARKED_READ, handleAllNotificationsMarkedRead);
        socket.on(SOCKET_EVENTS.FRIEND_REQUEST_RECEIVED, handleFriendRequestReceived);
        socket.on(SOCKET_EVENTS.TEAM_INVITATION_RECEIVED, handleTeamInvitationReceived);

        return () => {
            socket.off(SOCKET_EVENTS.NOTIFICATION_RECEIVED, handleNotificationReceived);
            socket.off(SOCKET_EVENTS.NOTIFICATION_MARKED_READ, handleNotificationMarkedRead);
            socket.off(SOCKET_EVENTS.NOTIFICATION_ALL_MARKED_READ, handleAllNotificationsMarkedRead);
            socket.off(SOCKET_EVENTS.FRIEND_REQUEST_RECEIVED, handleFriendRequestReceived);
            socket.off(SOCKET_EVENTS.TEAM_INVITATION_RECEIVED, handleTeamInvitationReceived);
        };
    }, [socket]);

    const markNotificationAsRead = async (notificationId) => {
        try {
            const { data } = await api.put(
                `/notifications/mark-read/${notificationId}`,
                {},
                { headers: authHeaders }
            );

            if (data?.success) {
                setNotifications((prev) =>
                    prev.map((notification) =>
                        notification._id === notificationId
                            ? { ...notification, isRead: true }
                            : notification
                    )
                );
                setUnreadNotificationsCount((prev) => Math.max(0, prev - 1));
            }
        } catch (error) {
            if (error?.response?.status === 401) {
                await logout();
            }
        }
    };

    const markNotificationsAsRead = async () => {
        try {
            const { data } = await api.put(
                '/notifications/mark-all-read',
                {},
                { headers: authHeaders }
            );

            if (data?.success) {
                setNotifications((prev) => prev.map((notification) => ({ ...notification, isRead: true })));
                setUnreadNotificationsCount(0);
            }
        } catch (error) {
            if (error?.response?.status === 401) {
                await logout();
            }
        }
    };

    const value = {
        navigate,
        user,
        setUser,
        updateProfile,
        token,
        setToken,
        logout,
        ensureAuthenticated,
        fetchCurrentUser,
        notifications,
        setNotifications,
        unreadNotificationsCount,
        setUnreadNotificationsCount,
        authHeaders,
        fetchNotifications,
        markNotificationAsRead,
        markNotificationsAsRead,
        socket,
    };

    return <AppContext.Provider value={value}>{props.children}</AppContext.Provider>;
};
