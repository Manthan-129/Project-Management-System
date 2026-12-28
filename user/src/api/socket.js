import { io } from 'socket.io-client';
import { BASE_URL } from './apiPaths.js';
import { SOCKET_EVENTS } from './socketEvents.js';

let socket = null;
const socketSubscribers = new Set();

const notifySocketSubscribers = () => {
    socketSubscribers.forEach((subscriber) => subscriber());
};

const normalizeBaseUrl = (value) => {
    if (!value || typeof value !== 'string') {
        return 'http://localhost:5000';
    }
    return value.trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '') || 'http://localhost:5000';
};

export const getSocket = () => socket;

export const subscribeToSocket = (subscriber) => {
    socketSubscribers.add(subscriber);
    return () => socketSubscribers.delete(subscriber);
};

export const connectSocket = (token) => {
    if (!token) return null;

    if (socket && socket.connected && socket.auth?.token === token) {
        return socket;
    }

    if (socket) {
        socket.disconnect();
    }

    const backendUrl = normalizeBaseUrl(BASE_URL);

    socket = io(backendUrl, {
        auth: { token },
        transports: ['websocket'],
        reconnection: true,
        reconnectionAttempts: 10,
        reconnectionDelay: 2000,
    });

    socket.on('connect_error', (error) => {
        console.warn('WebSocket connection notice:', error.message);
    });

    notifySocketSubscribers();
    return socket;
};

export const subscribeToTeamRoom = (teamId, callback) => {
    if (!socket || !teamId) return;
    socket.emit(SOCKET_EVENTS.TEAM_SUBSCRIBE, teamId, callback);
};

export const unsubscribeFromTeamRoom = (teamId, callback) => {
    if (!socket || !teamId) return;
    socket.emit(SOCKET_EVENTS.TEAM_UNSUBSCRIBE, teamId, callback);
};

export const disconnectSocket = () => {
    if (socket) {
        socket.disconnect();
        socket = null;
        notifySocketSubscribers();
    }
};
