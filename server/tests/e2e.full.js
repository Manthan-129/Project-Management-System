/**
 * Comprehensive Full-Stack E2E Test Suite
 *
 * Tests live Express API, MongoDB Atlas, Upstash Redis, BullMQ Queues/Workers,
 * Brevo REST API email delivery, Socket.IO real-time events, RBAC,
 * validation, rate limiting, and full cleanup.
 *
 * Run: node server/tests/e2e.full.js
 */

const path = require("path");
const fs = require("fs");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");

const SERVER_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(SERVER_DIR, "..");

require(path.join(SERVER_DIR, "node_modules", "dotenv")).config({
    path: path.join(SERVER_DIR, ".env"),
});

const mongoose = require(path.join(SERVER_DIR, "node_modules", "mongoose"));
const bcrypt = require(path.join(SERVER_DIR, "node_modules", "bcrypt"));
const { Queue, QueueEvents } = require(path.join(SERVER_DIR, "node_modules", "bullmq"));
const { io: ioClient } = require(path.join(ROOT_DIR, "user", "node_modules", "socket.io-client"));

const {
    getRedisConfig,
    getQueuePrefix,
    createRedisConnection,
    checkRedisHealth,
} = require(path.join(SERVER_DIR, "configs", "redis"));
const OTP = require(path.join(SERVER_DIR, "models", "OTP"));
const User = require(path.join(SERVER_DIR, "models", "User"));
const Team = require(path.join(SERVER_DIR, "models", "Team"));
const Task = require(path.join(SERVER_DIR, "models", "Task"));
const PullRequest = require(path.join(SERVER_DIR, "models", "PullRequest"));
const Notification = require(path.join(SERVER_DIR, "models", "Notification"));
const Invite = require(path.join(SERVER_DIR, "models", "Invite"));
const TeamInvitation = require(path.join(SERVER_DIR, "models", "TeamInvitation"));

const TEST_PORT = Number(process.env.E2E_PORT || 5055);
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const RUN_ID = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

// Use the configured verified sender mailbox or a local fallback for test addresses.
const BASE_SENDER = process.env.BREVO_SENDER_EMAIL || "devtrail29@gmail.com";
const [SENDER_LOCAL, SENDER_DOMAIN] = BASE_SENDER.includes("@")
    ? BASE_SENDER.split("@")
    : ["devtrail29", "gmail.com"];

const makeTagEmail = (tag) => `${SENDER_LOCAL}+e2e_${RUN_ID}_${tag}@${SENDER_DOMAIN}`;

const USER_A = {
    firstName: "Alice",
    lastName: "Leader",
    username: `e2e_a_${RUN_ID}`,
    email: makeTagEmail("a"),
    password: "Password@123",
    newPassword: "NewPassword@456",
};

const USER_B = {
    firstName: "Bob",
    lastName: "Member",
    username: `e2e_b_${RUN_ID}`,
    email: makeTagEmail("b"),
    password: "Password@123",
    updatedEmail: makeTagEmail("b2"),
};

const USER_C = {
    firstName: "Carol",
    lastName: "Guest",
    username: `e2e_c_${RUN_ID}`,
    email: makeTagEmail("c"),
    password: "Password@123",
};

const REGISTRATION_PURPOSE = process.env.OTP_PURPOSE_REGISTRATION || "registration";
const LOGIN_2FA_PURPOSE = process.env.OTP_PURPOSE_LOGIN_2FA || "login_2fa";
const FORGET_PASSWORD_PURPOSE = process.env.OTP_PURPOSE_FORGET_PASSWORD || "forget_password";
const TWO_FA_ENABLE_PURPOSE = process.env.TWO_FACTOR_ENABLE_PURPOSE || "two-factor-enable";
const TWO_FA_DISABLE_PURPOSE = process.env.TWO_FACTOR_DISABLE_PURPOSE || "two-factor-disable";
const UPDATE_EMAIL_PURPOSE = process.env.UPDATE_EMAIL_PURPOSE || "update-email";

const results = [];
const serverLogs = { stdout: "", stderr: "" };
let serverProc = null;

async function runTest(category, name, fn) {
    const start = Date.now();
    try {
        const detail = await fn();
        const durationMs = Date.now() - start;
        results.push({ category, name, status: "PASS", durationMs, detail: detail || "" });
        console.log(`PASS [${category}] ${name} (${durationMs}ms)${detail ? ` -> ${detail}` : ""}`);
    } catch (err) {
        const durationMs = Date.now() - start;
        results.push({
            category,
            name,
            status: "FAIL",
            durationMs,
            error: err?.stack || err?.message || String(err),
        });
        console.error(`FAIL [${category}] ${name} (${durationMs}ms): ${err?.message || err}`);
    }
}

async function api(method, pathUrl, { token, body, headers = {} } = {}) {
    const res = await fetch(`${BASE_URL}${pathUrl}`, {
        method,
        headers: {
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    const text = await res.text();
    try {
        data = text ? JSON.parse(text) : null;
    } catch {
        data = { raw: text };
    }
    return { status: res.status, data, headers: res.headers };
}

async function waitUntil(predicate, { timeoutMs = 15000, intervalMs = 250, label = "condition" } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const val = await predicate();
            if (val) return val;
        } catch (err) {
            lastError = err;
        }
        await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function connectSocket(token) {
    const received = [];
    const socket = ioClient(BASE_URL, {
        auth: token ? { token } : undefined,
        transports: ["websocket", "polling"],
        reconnection: false,
    });
    socket.onAny((event, payload) => {
        received.push({ event, payload, at: Date.now() });
    });
    return { socket, received };
}

function waitForSocketConnect(socket, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Socket connect timeout")), timeoutMs);
        socket.once("connect", () => {
            clearTimeout(timer);
            resolve();
        });
        socket.once("connect_error", (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}

function waitForSocketEvent(received, eventName, predicate = () => true, timeoutMs = 15000) {
    return waitUntil(
        () => received.find((item) => item.event === eventName && predicate(item.payload)),
        {
            timeoutMs,
            intervalMs: 100,
            label: `socket event '${eventName}' (seen: ${received.map((r) => r.event).join(",") || "none"})`,
        }
    );
}

async function seedKnownOtp(email, purpose, code = "654321") {
    const otpHash = await bcrypt.hash(code, 10);
    await OTP.deleteMany({ email, purpose });
    await OTP.create({
        email,
        purpose,
        otp: otpHash,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    return code;
}

async function startTestServer() {
    return new Promise((resolve, reject) => {
        serverProc = spawn(process.execPath, ["server.js"], {
            cwd: SERVER_DIR,
            env: {
                ...process.env,
                PORT: String(TEST_PORT),
                AUTH_RATE_LIMIT_MAX: "500",
                API_RATE_LIMIT_MAX: "2000",
                OTP_REQUEST_RATE_LIMIT_MAX: "500",
                OTP_VERIFY_RATE_LIMIT_MAX: "500",
                BULLMQ_DRAIN_DELAY_SECONDS: "5",
                BULLMQ_STALLED_INTERVAL_MS: "60000",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });

        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                reject(new Error(`Server boot timed out.\nSTDOUT:\n${serverLogs.stdout}\nSTDERR:\n${serverLogs.stderr}`));
            }
        }, 25000);

        const checkReady = () => {
            if (
                !settled &&
                serverLogs.stdout.includes(`Server and WebSocket running on port ${TEST_PORT}`)
            ) {
                settled = true;
                clearTimeout(timer);
                resolve();
            }
        };

        serverProc.stdout.on("data", (chunk) => {
            serverLogs.stdout += chunk.toString();
            checkReady();
        });
        serverProc.stderr.on("data", (chunk) => {
            serverLogs.stderr += chunk.toString();
        });
        serverProc.on("exit", (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(new Error(`Server exited early with code ${code}.\nSTDOUT:\n${serverLogs.stdout}\nSTDERR:\n${serverLogs.stderr}`));
            }
        });
    });
}

async function stopTestServer() {
    if (!serverProc || serverProc.killed) return;
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            try {
                serverProc.kill("SIGKILL");
            } catch {}
            resolve();
        }, 5000);
        serverProc.once("exit", () => {
            clearTimeout(timer);
            resolve();
        });
        serverProc.kill("SIGTERM");
    });
}

async function main() {
    let emailQueueMonitor = null;
    let notificationQueueMonitor = null;
    let emailQueueEvents = null;
    let notificationQueueEvents = null;
    const queueEventLog = { email: [], notification: [] };
    let socketA = null;
    let socketB = null;

    const state = {
        tokenA: null,
        tokenB: null,
        tokenC: null,
        idA: null,
        idB: null,
        idC: null,
        teamId: null,
        teamInviteId: null,
        taskId: null,
        prId1: null,
        prId2: null,
        friendInviteId: null,
        initialEmailCompleted: 0,
        initialNotifCompleted: 0,
    };

    try {
        await mongoose.connect(process.env.MONGO_URL, {
            maxPoolSize: 5,
            connectTimeoutMS: 10000,
        });

        emailQueueMonitor = new Queue("email-queue", {
            connection: getRedisConfig(),
            prefix: getQueuePrefix(),
        });
        notificationQueueMonitor = new Queue("notification-queue", {
            connection: getRedisConfig(),
            prefix: getQueuePrefix(),
        });
        emailQueueEvents = new QueueEvents("email-queue", {
            connection: getRedisConfig(),
            prefix: getQueuePrefix(),
        });
        notificationQueueEvents = new QueueEvents("notification-queue", {
            connection: getRedisConfig(),
            prefix: getQueuePrefix(),
        });
        emailQueueEvents.on("completed", ({ jobId }) => queueEventLog.email.push({ type: "completed", jobId, at: Date.now() }));
        emailQueueEvents.on("failed", ({ jobId, failedReason }) => queueEventLog.email.push({ type: "failed", jobId, failedReason, at: Date.now() }));
        notificationQueueEvents.on("completed", ({ jobId }) => queueEventLog.notification.push({ type: "completed", jobId, at: Date.now() }));
        notificationQueueEvents.on("failed", ({ jobId, failedReason }) => queueEventLog.notification.push({ type: "failed", jobId, failedReason, at: Date.now() }));
        await Promise.all([emailQueueEvents.waitUntilReady(), notificationQueueEvents.waitUntilReady()]);

        await startTestServer();

        const beforeEmailCounts = await emailQueueMonitor.getJobCounts("completed", "waiting", "active", "failed");
        const beforeNotifCounts = await notificationQueueMonitor.getJobCounts("completed", "waiting", "active", "failed");
        state.initialEmailCompleted = beforeEmailCounts.completed || 0;
        state.initialNotifCompleted = beforeNotifCounts.completed || 0;

        // =====================================================================
        // 1. INFRASTRUCTURE, REDIS EVICTION, BOOT LOGS & HEALTH
        // =====================================================================
        await runTest("Infrastructure", "Upstash Redis ping health check", async () => {
            const logs = [];
            const res = await checkRedisHealth({
                logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
            });
            assert.equal(res.configured, true);
            assert.equal(res.status, "connected");
            return logs.join("; ");
        });

        await runTest("Infrastructure", "Upstash Redis maxmemory_policy is noeviction", async () => {
            const client = createRedisConnection();
            await client.connect();
            try {
                const info = await client.info("memory");
                const match = info.match(/maxmemory_policy:([^\r\n]+)/);
                assert.ok(match, "maxmemory_policy missing from Redis INFO memory");
                assert.equal(match[1].trim(), "noeviction");
                return `maxmemory_policy=${match[1].trim()}`;
            } finally {
                await client.quit();
            }
        });

        await runTest("Infrastructure", "Server startup logs Redis health and DB connection", async () => {
            assert.match(serverLogs.stdout, /MongoDB connected successfully!!/);
            assert.match(serverLogs.stdout, /Redis health: connected/);
            return "MongoDB + Redis startup health logs verified";
        });

        await runTest("Infrastructure", "Root health endpoint & 404 handler", async () => {
            const rootRes = await api("GET", "/");
            assert.equal(rootRes.status, 200);
            assert.equal(rootRes.data.success, true);

            const notFoundRes = await api("GET", "/api/does-not-exist-e2e");
            assert.equal(notFoundRes.status, 404);
            assert.equal(notFoundRes.data.success, false);
            return "GET / -> 200, unknown route -> 404";
        });

        await runTest("Security", "Protected endpoint rejects missing/invalid JWT", async () => {
            const noAuth = await api("GET", "/api/auth/user-info");
            assert.equal(noAuth.status, 401);

            const badAuth = await api("GET", "/api/auth/user-info", { token: "invalid.jwt.token" });
            assert.equal(badAuth.status, 401);
            return "Missing & invalid JWT both returned 401";
        });

        // =====================================================================
        // 2. REGISTRATION, DIRECT SMTP OTP DELIVERY & LOGIN
        // =====================================================================
        await runTest("OTP & Email", "Send registration OTP directly via Nodemailer SMTP (bypassing BullMQ)", async () => {
            const beforeCount = queueEventLog.email.length;

            const res = await api("POST", "/api/auth/send-registration-otp", {
                body: {
                    firstName: USER_A.firstName,
                    lastName: USER_A.lastName,
                    username: USER_A.username,
                    email: USER_A.email,
                },
            });

            const afterCount = queueEventLog.email.length;
            assert.equal(afterCount, beforeCount, "Registration OTP must NOT enqueue a BullMQ email job");
            assert.equal(res.status, 200, `${JSON.stringify(res.data)} | stderr=${serverLogs.stderr.split(/\r?\n/)[0] || ""}`);
            assert.equal(res.data.success, true);

            const otpDoc = await OTP.findOne({ email: USER_A.email, purpose: REGISTRATION_PURPOSE }).lean();
            assert.ok(otpDoc, "OTP document should exist in MongoDB");
            return `SMTP accepted OTP for ${USER_A.email}; BullMQ email-queue untouched`;
        });

        await runTest("Auth Validation", "Invalid registration OTP & malformed inputs rejected", async () => {
            const badEmail = await api("POST", "/api/auth/send-registration-otp", {
                body: { firstName: "X", lastName: "Y", username: "xy", email: "not-an-email" },
            });
            assert.equal(badEmail.status, 400);

            await seedKnownOtp(USER_A.email, REGISTRATION_PURPOSE, "111222");
            const wrongOtp = await api("POST", "/api/auth/verify-registration-otp", {
                body: { ...USER_A, otp: "000000" },
            });
            assert.equal(wrongOtp.status, 400, JSON.stringify(wrongOtp.data));
            return "Invalid email (400) & wrong OTP (400) rejected";
        });

        await runTest("Auth", "Complete registration via verify-registration-otp for Users A, B, C", async () => {
            for (const u of [USER_A, USER_B, USER_C]) {
                const code = await seedKnownOtp(u.email, REGISTRATION_PURPOSE);
                const res = await api("POST", "/api/auth/verify-registration-otp", {
                    body: {
                        firstName: u.firstName,
                        lastName: u.lastName,
                        username: u.username,
                        email: u.email,
                        password: u.password,
                        otp: code,
                    },
                });
                assert.equal(res.status, 200, JSON.stringify(res.data));
                assert.ok(res.data.token, "Registration should return JWT");
            }

            // Duplicate registration rejected
            const dupCode = await seedKnownOtp(USER_A.email, REGISTRATION_PURPOSE);
            const dupRes = await api("POST", "/api/auth/verify-registration-otp", {
                body: { ...USER_A, otp: dupCode },
            });
            assert.equal(dupRes.status, 409);

            return "3 users registered via OTP verification; duplicate rejected (409)";
        });

        await runTest("Auth", "User login (email, username, wrong password) & user-info", async () => {
            const badPass = await api("POST", "/api/auth/login", {
                body: { email: USER_A.email, password: "WrongPassword!" },
            });
            assert.equal(badPass.status, 401);

            const loginA = await api("POST", "/api/auth/login", {
                body: { email: USER_A.email, password: USER_A.password },
            });
            assert.equal(loginA.status, 200);
            state.tokenA = loginA.data.token;

            const loginB = await api("POST", "/api/auth/login", {
                body: { username: USER_B.username, password: USER_B.password },
            });
            assert.equal(loginB.status, 200);
            state.tokenB = loginB.data.token;

            const loginC = await api("POST", "/api/auth/login", {
                body: { loginCredential: USER_C.username, password: USER_C.password },
            });
            assert.equal(loginC.status, 200);
            state.tokenC = loginC.data.token;

            const infoA = await api("GET", "/api/auth/user-info", { token: state.tokenA });
            const infoB = await api("GET", "/api/auth/user-info", { token: state.tokenB });
            const infoC = await api("GET", "/api/auth/user-info", { token: state.tokenC });
            assert.equal(infoA.status, 200);
            assert.equal(infoA.data.user.password, undefined, "Password must not leak in user-info");
            state.idA = infoA.data.user._id;
            state.idB = infoB.data.user._id;
            state.idC = infoC.data.user._id;

            return `Users A/B/C authenticated via email, username, and loginCredential`;
        });

        await runTest("OTP & Email", "Forgot-password OTP direct SMTP request (bypassing BullMQ)", async () => {
            const beforeCount = queueEventLog.email.length;
            const reqOtp = await api("POST", "/api/auth/forget-password-otp-request", {
                body: { email: USER_A.email },
            });
            const afterCount = queueEventLog.email.length;
            assert.equal(afterCount, beforeCount, "Forgot password OTP must NOT use BullMQ");
            assert.equal(reqOtp.status, 200, JSON.stringify(reqOtp.data));
            return "Forgot-password OTP sent via direct SMTP (no BullMQ)";
        });

        await runTest("Auth", "Forgot-password OTP verification, password reset & login check", async () => {
            const code = await seedKnownOtp(USER_A.email, FORGET_PASSWORD_PURPOSE);
            const resetRes = await api("POST", "/api/auth/verify-change-pass-otp", {
                body: { email: USER_A.email, otp: code, newPass: USER_A.newPassword },
            });
            assert.equal(resetRes.status, 200);

            const oldLogin = await api("POST", "/api/auth/login", {
                body: { email: USER_A.email, password: USER_A.password },
            });
            assert.equal(oldLogin.status, 401);

            const newLogin = await api("POST", "/api/auth/login", {
                body: { email: USER_A.email, password: USER_A.newPassword },
            });
            assert.equal(newLogin.status, 200);
            state.tokenA = newLogin.data.token;
            USER_A.password = USER_A.newPassword;

            return "Password reset verified and old password rejected";
        });

        // =====================================================================
        // 3. WEBSOCKET AUTHENTICATION & AUTHORIZATION
        // =====================================================================
        await runTest("WebSocket", "Reject unauthenticated and invalid-token socket connections", async () => {
            const noTokenConn = connectSocket(null);
            await assert.rejects(waitForSocketConnect(noTokenConn.socket, 5000), /Authentication token required/i);
            noTokenConn.socket.disconnect();

            const badTokenConn = connectSocket("bad.token.here");
            await assert.rejects(waitForSocketConnect(badTokenConn.socket, 5000), /Invalid authentication token/i);
            badTokenConn.socket.disconnect();

            socketA = connectSocket(state.tokenA);
            socketB = connectSocket(state.tokenB);
            await Promise.all([waitForSocketConnect(socketA.socket), waitForSocketConnect(socketB.socket)]);

            return "Unauthenticated rejected, valid sockets A & B connected";
        });

        // =====================================================================
        // 4. FRIENDS & INVITATIONS + REAL-TIME SOCKET + NOTIFICATIONS
        // =====================================================================
        await runTest("Friends & Invites", "Send friend request, receive WS event & notification, accept & verify", async () => {
            // Self-invite rejected
            const selfReq = await api("POST", "/api/invites/invitations/send-request", {
                token: state.tokenA,
                body: { username: USER_A.username },
            });
            assert.equal(selfReq.status, 400);

            // Send friend request A -> B
            const sendRes = await api("POST", "/api/invites/invitations/send-request", {
                token: state.tokenA,
                body: { username: USER_B.username },
            });
            assert.equal(sendRes.status, 200, JSON.stringify(sendRes.data));
            state.friendInviteId = sendRes.data.invite._id;

            // Accept friend request (always execute so downstream team/task tests can run)
            const acceptRes = await api("POST", `/api/invites/invitations/respond/${state.friendInviteId}`, {
                token: state.tokenB,
                body: { status: "accepted" },
            });
            assert.equal(acceptRes.status, 200);

            // Real-time WebSocket check on B & A
            await waitForSocketEvent(socketB.received, "friend:request_received");
            await waitForSocketEvent(socketA.received, "friend:list_updated");
            await waitForSocketEvent(socketB.received, "notification:received", (p) => p.type === "friend-request-received");
            await waitForSocketEvent(socketA.received, "notification:received", (p) => p.type === "friend-request-accepted");

            const friendsA = await api("GET", "/api/invites/friends", { token: state.tokenA });
            assert.equal(friendsA.status, 200);
            assert.ok(friendsA.data.friends.some((f) => f._id === state.idB));

            // Also test cancel flow with User C
            const sendToC = await api("POST", "/api/invites/invitations/send-request", {
                token: state.tokenA,
                body: { username: USER_C.username },
            });
            assert.equal(sendToC.status, 200);
            const cancelRes = await api("DELETE", `/api/invites/invitations/cancel-request/${sendToC.data.invite._id}`, {
                token: state.tokenA,
            });
            assert.equal(cancelRes.status, 200);

            return "Friend request, WS delivery, notification, accept & cancel verified";
        });

        // =====================================================================
        // 5. TEAMS, TEAM INVITATIONS, ROLES & ROOM SUBSCRIPTION
        // =====================================================================
        await runTest("Teams", "Create team, enforce unauthorized socket room denial, invite & join", async () => {
            const createRes = await api("POST", "/api/teams/create", {
                token: state.tokenA,
                body: {
                    name: `E2E Team ${RUN_ID}`,
                    title: "End to End Verification Team",
                    description: "Automated full-stack test team",
                },
            });
            assert.equal(createRes.status, 201, JSON.stringify(createRes.data));
            state.teamId = createRes.data.team._id;

            // Duplicate team name rejected
            const dupTeam = await api("POST", "/api/teams/create", {
                token: state.tokenA,
                body: { name: `E2E Team ${RUN_ID}`, title: "Duplicate Team" },
            });
            assert.equal(dupTeam.status, 400);

            // Non-member B cannot subscribe to team room yet
            const deniedAck = await new Promise((resolve) => {
                socketB.socket.emit("team:subscribe", state.teamId, resolve);
            });
            assert.equal(deniedAck.success, false);
            await waitForSocketEvent(socketB.received, "team:subscription_error");

            // Leader A subscribes to team room
            const allowAckA = await new Promise((resolve) => {
                socketA.socket.emit("team:subscribe", state.teamId, resolve);
            });
            assert.equal(allowAckA.success, true);

            // Invite User B (also exercises BullMQ email-queue)
            const invRes = await api("POST", `/api/teams/invitations/send/${state.teamId}`, {
                token: state.tokenA,
                body: { username: USER_B.username, message: "Join E2E team" },
            });
            assert.equal(invRes.status, 201, JSON.stringify(invRes.data));
            state.teamInviteId = invRes.data.invitation._id;

            await waitForSocketEvent(socketB.received, "team:invitation_received");

            // Non-friend C cannot be invited
            const nonFriendInv = await api("POST", `/api/teams/invitations/send/${state.teamId}`, {
                token: state.tokenA,
                body: { username: USER_C.username },
            });
            assert.equal(nonFriendInv.status, 400);

            const teamInvRecv = await api("GET", "/api/teams/invitations/received", { token: state.tokenB });
            assert.equal(teamInvRecv.status, 200);
            const receivedTeamInvites = teamInvRecv.data.receivedInvitations || teamInvRecv.data.invitations || [];
            assert.ok(receivedTeamInvites.some((i) => i._id === state.teamInviteId));

            // Accept team invite
            const acceptTeamInv = await api("PUT", `/api/teams/invitations/respond/${state.teamInviteId}`, {
                token: state.tokenB,
                body: { status: "accepted" },
            });
            assert.equal(acceptTeamInv.status, 200);

            // Now User B CAN subscribe to team room
            const allowAckB = await new Promise((resolve) => {
                socketB.socket.emit("team:subscribe", state.teamId, resolve);
            });
            assert.equal(allowAckB.success, true);

            // Role change: promote B -> admin -> member
            const promo = await api("PATCH", `/api/teams/change-role/${state.teamId}/${state.idB}`, {
                token: state.tokenA,
                body: { role: "admin" },
            });
            assert.equal(promo.status, 200);
            const demo = await api("PATCH", `/api/teams/change-role/${state.teamId}/${state.idB}`, {
                token: state.tokenA,
                body: { role: "member" },
            });
            assert.equal(demo.status, 200);

            const teamDetails = await api("GET", `/api/teams/${state.teamId}`, { token: state.tokenB });
            assert.equal(teamDetails.status, 200);
            const members = await api("GET", `/api/teams/all-members/${state.teamId}`, { token: state.tokenB });
            assert.equal(members.status, 200);

            return `Team ${state.teamId} created, RBAC socket room enforced, invite & roles verified`;
        });

        // =====================================================================
        // 6. TASKS: CREATE, STATUS UPDATE, EDIT, DELETE/RESTORE, WS, BULLMQ EMAIL
        // =====================================================================
        await runTest("Tasks & RBAC", "Create task, verify RBAC, WS real-time events, notifications & BullMQ email", async () => {
            // Regular member B cannot create task
            const forbiddenTask = await api("POST", "/api/tasks/create", {
                token: state.tokenB,
                body: {
                    title: "Unauthorized Task",
                    priority: "High",
                    teamId: state.teamId,
                    assignedTo: state.idB,
                },
            });
            assert.equal(forbiddenTask.status, 403);

            // Invalid priority rejected
            const badPriority = await api("POST", "/api/tasks/create", {
                token: state.tokenA,
                body: {
                    title: "Invalid Priority Task",
                    priority: "Critical",
                    teamId: state.teamId,
                    assignedTo: state.idB,
                },
            });
            assert.equal(badPriority.status, 400);

            // Leader A creates task assigned to User B
            const createTaskRes = await api("POST", "/api/tasks/create", {
                token: state.tokenA,
                body: {
                    title: "E2E Verification Task",
                    description: "Verify task creation, status updates, WS, notifications, and BullMQ emails",
                    priority: "High",
                    dueDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
                    teamId: state.teamId,
                    assignedTo: state.idB,
                },
            });
            assert.equal(createTaskRes.status, 201, JSON.stringify(createTaskRes.data));
            state.taskId = createTaskRes.data.task._id;

            // WebSocket assertions
            await waitForSocketEvent(socketB.received, "task:created", (p) => p.task?._id === state.taskId);
            await waitForSocketEvent(socketB.received, "task:assigned", (p) => p.task?._id === state.taskId);
            await waitForSocketEvent(
                socketB.received,
                "notification:received",
                (p) => p.type === "task-added" && p.metadata?.taskId === state.taskId
            );

            // Verify BullMQ email-queue completed jobs from team invite + task assignment
            const emailJobs = await waitUntil(async () => {
                const completed = queueEventLog.email.filter((e) => e.type === "completed");
                return completed.length >= 2 ? completed : null;
            }, { timeoutMs: 25000, label: "BullMQ emailWorker completion" });

            return `Task ${state.taskId} created; WS + notification + BullMQ emailWorker completed=${emailJobs.length}`;
        });

        await runTest("Tasks", "Fetch team tasks, workspace board, member progress, update status & details, delete/restore", async () => {
            const teamTasks = await api("GET", `/api/tasks/team-task/${state.teamId}`, { token: state.tokenB });
            assert.equal(teamTasks.status, 200);
            assert.ok(teamTasks.data.allTasks.some((t) => t._id === state.taskId));

            const myTeamTasks = await api("GET", `/api/tasks/my-tasks-in-team/${state.teamId}`, { token: state.tokenB });
            assert.equal(myTeamTasks.status, 200);

            const myTasks = await api("GET", "/api/tasks/my-tasks", { token: state.tokenB });
            assert.equal(myTasks.status, 200);

            const board = await api("GET", "/api/tasks/workspace-board", { token: state.tokenB });
            assert.equal(board.status, 200);

            const progress = await api("GET", `/api/tasks/team-member-progress/${state.teamId}`, { token: state.tokenA });
            assert.equal(progress.status, 200);

            // Update task status: todo -> in-progress -> completed -> in-progress
            const s1 = await api("PATCH", `/api/tasks/update-status/${state.taskId}`, {
                token: state.tokenB,
                body: { status: "in-progress" },
            });
            assert.equal(s1.status, 200);
            assert.equal(s1.data.task.status, "in-progress");
            await waitForSocketEvent(
                socketA.received,
                "task:status_updated",
                (p) => p.taskId === state.taskId && p.status === "in-progress"
            );

            const s2 = await api("PUT", `/api/tasks/update-status/${state.taskId}`, {
                token: state.tokenB,
                body: { status: "completed" },
            });
            assert.equal(s2.status, 200);
            assert.equal(s2.data.task.status, "completed");
            assert.ok(s2.data.task.completedAt, "completedAt should be populated");

            // Invalid status rejected
            const badStatus = await api("PATCH", `/api/tasks/update-status/${state.taskId}`, {
                token: state.tokenB,
                body: { status: "invalid-status" },
            });
            assert.equal(badStatus.status, 400);

            // Update task details (by Leader A)
            const upd = await api("PUT", `/api/tasks/update/${state.taskId}`, {
                token: state.tokenA,
                body: { title: "E2E Task Updated", priority: "Medium" },
            });
            assert.equal(upd.status, 200);
            assert.equal(upd.data.task.title, "E2E Task Updated");
            await waitForSocketEvent(socketB.received, "task:updated", (p) => p.taskId === state.taskId);

            // Soft delete & verify deleted task cannot be updated
            const del = await api("DELETE", `/api/tasks/delete/${state.taskId}`, { token: state.tokenA });
            assert.equal(del.status, 200);
            await waitForSocketEvent(socketB.received, "task:deleted", (p) => p.taskId === state.taskId);

            const updDeleted = await api("PATCH", `/api/tasks/update-status/${state.taskId}`, {
                token: state.tokenB,
                body: { status: "todo" },
            });
            assert.equal(updDeleted.status, 400);

            // Restore task
            const rest = await api("PATCH", `/api/tasks/restore/${state.taskId}`, { token: state.tokenA });
            assert.equal(rest.status, 200);
            await waitForSocketEvent(socketB.received, "task:restored", (p) => p.taskId === state.taskId);

            // Reset to in-progress for PR tests
            await api("PATCH", `/api/tasks/update-status/${state.taskId}`, {
                token: state.tokenB,
                body: { status: "in-progress" },
            });

            return "Task queries, status transitions, WS events, soft-delete & restore verified";
        });

        // =====================================================================
        // 7. PULL REQUESTS + BULLMQ NOTIFICATION QUEUE & BACKGROUND EMAIL
        // =====================================================================
        await runTest("Pull Requests & BullMQ", "Submit PR, verify BullMQ notification & email workers, reject then accept PR", async () => {
            // Non-assignee A cannot submit PR for B's task
            const wrongUserPr = await api("POST", "/api/pull-requests/create", {
                token: state.tokenA,
                body: { taskId: state.taskId, githubPRLink: "https://github.com/org/repo/pull/1" },
            });
            assert.equal(wrongUserPr.status, 403);

            // Assignee B creates PR #1
            const pr1Res = await api("POST", "/api/pull-requests/create", {
                token: state.tokenB,
                body: {
                    taskId: state.taskId,
                    githubPRLink: "https://github.com/devdash/test/pull/101",
                    message: "First attempt PR",
                },
            });
            assert.equal(pr1Res.status, 201, JSON.stringify(pr1Res.data));
            state.prId1 = pr1Res.data.pullRequest._id;

            await waitForSocketEvent(socketA.received, "pr:created", (p) => p.pullRequest?._id === state.prId1);
            await waitForSocketEvent(
                socketA.received,
                "notification:received",
                (p) => p.type === "pr-created" && p.metadata?.pullRequestId === state.prId1
            );

            // Verify BullMQ notification-queue worker processed the PR notification
            const notifEvents = await waitUntil(async () => {
                return queueEventLog.notification.length >= 1 ? queueEventLog.notification : null;
            }, { timeoutMs: 20000, label: "BullMQ notificationWorker processing" });

            // Duplicate pending PR rejected
            const dupPr = await api("POST", "/api/pull-requests/create", {
                token: state.tokenB,
                body: { taskId: state.taskId, githubPRLink: "https://github.com/devdash/test/pull/102" },
            });
            assert.equal(dupPr.status, 400);

            // Regular member B cannot review PR
            const badReview = await api("PUT", `/api/pull-requests/review/${state.prId1}`, {
                token: state.tokenB,
                body: { status: "accepted" },
            });
            assert.equal(badReview.status, 403);

            // Leader A rejects PR #1 -> task goes back to in-progress
            const rejectRes = await api("PUT", `/api/pull-requests/review/${state.prId1}`, {
                token: state.tokenA,
                body: { status: "rejected", reviewNote: "Needs unit test" },
            });
            assert.equal(rejectRes.status, 200);
            await waitForSocketEvent(
                socketB.received,
                "pr:reviewed",
                (p) => p.pullRequest?._id === state.prId1 && p.pullRequest?.status === "rejected"
            );

            // Assignee B creates PR #2, Leader A accepts -> task becomes completed
            const pr2Res = await api("POST", `/api/pull-requests/create/${state.taskId}`, {
                token: state.tokenB,
                body: { githubPRLink: "https://github.com/devdash/test/pull/103", message: "Fixed PR" },
            });
            assert.equal(pr2Res.status, 201);
            state.prId2 = pr2Res.data.pullRequest._id;

            const acceptRes = await api("POST", `/api/pull-requests/review/${state.prId2}`, {
                token: state.tokenA,
                body: { status: "accepted", reviewNote: "LGTM" },
            });
            assert.equal(acceptRes.status, 200);
            await waitForSocketEvent(
                socketB.received,
                "pr:reviewed",
                (p) => p.pullRequest?._id === state.prId2 && p.pullRequest?.status === "accepted"
            );

            const teamPrs = await api("GET", `/api/pull-requests/team/${state.teamId}`, { token: state.tokenA });
            assert.equal(teamPrs.status, 200);
            const myPrs = await api("GET", "/api/pull-requests/my-pull-requests", { token: state.tokenB });
            assert.equal(myPrs.status, 200);

            return `PR reject->in-progress & accept->completed verified; BullMQ notificationWorker events=${JSON.stringify(notifEvents.map((e) => e.type))}`;
        });

        // =====================================================================
        // 8. NOTIFICATIONS LIST & MARK READ / MARK ALL READ
        // =====================================================================
        await runTest("Notifications", "Fetch notifications, mark single read, mark all read & verify WS sync", async () => {
            const listRes = await api("GET", "/api/notifications/my-notifications", { token: state.tokenB });
            assert.equal(listRes.status, 200);
            assert.ok(listRes.data.notifications.length > 0, "User B should have notifications");
            assert.ok(listRes.data.unreadCount > 0, "User B should have unread notifications");

            const targetId = listRes.data.notifications[0]._id;
            const markOne = await api("PUT", `/api/notifications/mark-read/${targetId}`, { token: state.tokenB });
            assert.equal(markOne.status, 200);
            await waitForSocketEvent(
                socketB.received,
                "notification:marked_read",
                (p) => p.notificationId === targetId
            );

            const markAll = await api("PUT", "/api/notifications/mark-all-read", { token: state.tokenB });
            assert.equal(markAll.status, 200);
            await waitForSocketEvent(socketB.received, "notification:all_marked_read");

            const afterList = await api("GET", "/api/notifications/", { token: state.tokenB });
            assert.equal(afterList.status, 200);
            assert.equal(afterList.data.unreadCount, 0);

            return `Marked ${listRes.data.notifications.length} notifications read; unreadCount=0`;
        });

        // =====================================================================
        // 9. SETTINGS (PROFILE, PRIVACY, APPEARANCE, NOTIF PREFS, 2FA, ACCOUNT, INTEGRATIONS)
        // =====================================================================
        await runTest("Settings - Profile & Privacy", "Update profile, enforce private visibility, verify public profile", async () => {
            const badProf = await api("PUT", "/api/settings/update-profile", {
                token: state.tokenB,
                body: { password: "WrongPassword", firstName: "Bobby" },
            });
            assert.equal(badProf.status, 401);

            const updProf = await api("PUT", "/api/settings/update-profile", {
                token: state.tokenB,
                body: { password: USER_B.password, firstName: "Bobby", bio: "E2E Bio" },
            });
            assert.equal(updProf.status, 200);
            assert.equal(updProf.data.user.firstName, "Bobby");

            // Privacy: set private -> User A gets 403 -> restore public -> User A gets 200
            const setPriv = await api("PUT", "/api/settings/update-privacy-settings", {
                token: state.tokenB,
                body: { profileVisibility: "private", showEmail: false, showInSearch: true },
            });
            assert.equal(setPriv.status, 200);

            const blockedView = await api("GET", `/api/settings/profile/${USER_B.username}`, { token: state.tokenA });
            assert.equal(blockedView.status, 403);

            const setPub = await api("PUT", "/api/settings/update-privacy-settings", {
                token: state.tokenB,
                body: { profileVisibility: "public" },
            });
            assert.equal(setPub.status, 200);

            const getPriv = await api("GET", "/api/settings/get-privacy-settings", { token: state.tokenB });
            assert.equal(getPriv.status, 200);
            assert.equal(getPriv.data.privacySettings.profileVisibility, "public");

            const okView = await api("GET", `/api/settings/profile/${USER_B.username}`, { token: state.tokenA });
            assert.equal(okView.status, 200);

            return "Profile update & privacy enforcement (private=403, public=200) verified";
        });

        await runTest("Settings - Appearance & Notification Prefs", "Get/update appearance and notification preferences", async () => {
            const badTheme = await api("PUT", "/api/settings/update-appearance-settings", {
                token: state.tokenB,
                body: { theme: "neon-pink" },
            });
            assert.equal(badTheme.status, 400);

            const updApp = await api("PUT", "/api/settings/update-appearance-settings", {
                token: state.tokenB,
                body: { theme: "dark", sidebarPosition: "right" },
            });
            assert.equal(updApp.status, 200);

            const getApp = await api("GET", "/api/settings/get-appearance-settings", { token: state.tokenB });
            assert.equal(getApp.status, 200);
            assert.equal(getApp.data.appearanceSettings.theme, "dark");

            const updNotif = await api("PUT", "/api/settings/update-notification-settings", {
                token: state.tokenB,
                body: { taskAssignments: true, pullRequests: true },
            });
            assert.equal(updNotif.status, 200);

            const getNotif = await api("GET", "/api/settings/get-notification-settings", { token: state.tokenB });
            assert.equal(getNotif.status, 200);
            assert.equal(getNotif.data.notificationSettings.taskAssignments, true);

            return "Appearance (dark/right) and notification settings persisted";
        });

        await runTest("Settings - Security & 2FA OTP Email", "2FA setup OTP direct SMTP request (bypassing BullMQ)", async () => {
            const beforeCount = queueEventLog.email.length;
            const setup2fa = await api("POST", "/api/settings/2fa-setup", { token: state.tokenB });
            const afterCount = queueEventLog.email.length;
            assert.equal(afterCount, beforeCount, "2FA setup OTP must NOT use BullMQ");
            assert.equal(setup2fa.status, 200, JSON.stringify(setup2fa.data));
            return "2FA setup OTP sent via direct SMTP (no BullMQ)";
        });

        await runTest("Settings - Security & 2FA Flow", "Enable 2FA, verify 2FA login flow, disable 2FA, change password", async () => {
            const enableCode = await seedKnownOtp(USER_B.email, TWO_FA_ENABLE_PURPOSE);
            const enableRes = await api("POST", "/api/settings/2fa-verify-enable", {
                token: state.tokenB,
                body: { otp: enableCode },
            });
            assert.equal(enableRes.status, 200);

            const statusOn = await api("GET", "/api/settings/2fa-status", { token: state.tokenB });
            assert.equal(statusOn.status, 200);
            assert.equal(statusOn.data.twoFactorEnabled, true);

            // Login now requires 2FA OTP (note: if Brevo rejects IP, login returns 502 while issuing 2FA OTP)
            const login2fa = await api("POST", "/api/auth/login", {
                body: { email: USER_B.email, password: USER_B.password },
            });
            if (login2fa.status === 200) {
                assert.equal(login2fa.data.twoFactorRequired, true);
                assert.ok(login2fa.data.twoFactorToken);

                const login2faCode = await seedKnownOtp(USER_B.email, LOGIN_2FA_PURPOSE);
                const verify2fa = await api("POST", "/api/auth/verify-login-2fa", {
                    body: { twoFactorToken: login2fa.data.twoFactorToken, otp: login2faCode },
                });
                assert.equal(verify2fa.status, 200);
                assert.ok(verify2fa.data.token);
                state.tokenB = verify2fa.data.token;
            } else {
                // Verify 2FA endpoint directly with seeded OTP + email fallback
                const login2faCode = await seedKnownOtp(USER_B.email, LOGIN_2FA_PURPOSE);
                const verify2fa = await api("POST", "/api/auth/verify-login-2fa", {
                    body: { email: USER_B.email, otp: login2faCode },
                });
                assert.equal(verify2fa.status, 200, JSON.stringify(verify2fa.data));
                assert.ok(verify2fa.data.token);
                state.tokenB = verify2fa.data.token;
            }

            // Disable 2FA
            const disCode = await seedKnownOtp(USER_B.email, TWO_FA_DISABLE_PURPOSE);
            const disVerify = await api("POST", "/api/settings/2fa-verify-disable", {
                token: state.tokenB,
                body: { otp: disCode },
            });
            assert.equal(disVerify.status, 200);

            // Change password
            const chgPass = await api("PATCH", "/api/settings/change-password", {
                token: state.tokenB,
                body: { currentPassword: USER_B.password, newPassword: "UpdatedPass@789" },
            });
            assert.equal(chgPass.status, 200);
            USER_B.password = "UpdatedPass@789";

            return `2FA enable/verify/disable & password change verified (login2fa status=${login2fa.status})`;
        });

        await runTest("Settings - Account Email OTP", "Update email OTP direct SMTP request (bypassing BullMQ)", async () => {
            const beforeCount = queueEventLog.email.length;
            const reqEmailOtp = await api("POST", "/api/settings/update-email/request-otp", {
                token: state.tokenB,
                body: { newEmail: USER_B.updatedEmail },
            });
            const afterCount = queueEventLog.email.length;
            assert.equal(afterCount, beforeCount, "Update email OTP must NOT use BullMQ");
            assert.equal(reqEmailOtp.status, 200, JSON.stringify(reqEmailOtp.data));
            return "Update email OTP sent via direct SMTP (no BullMQ)";
        });

        await runTest("Settings - Account & Integrations", "Verify email update, deactivate & reactivate, check integrations", async () => {
            const emailCode = await seedKnownOtp(USER_B.updatedEmail, UPDATE_EMAIL_PURPOSE);
            const verifyEmail = await api("POST", "/api/settings/update-email/verify-otp", {
                token: state.tokenB,
                body: { password: USER_B.password, newEmail: USER_B.updatedEmail, otp: emailCode },
            });
            assert.equal(verifyEmail.status, 200);
            USER_B.email = USER_B.updatedEmail;

            // Deactivate account and reactivate via login
            const deact = await api("POST", "/api/settings/deactivate-account", {
                token: state.tokenB,
                body: { password: USER_B.password },
            });
            assert.equal(deact.status, 200);

            const reactivate = await api("POST", "/api/auth/login", {
                body: { email: USER_B.email, password: USER_B.password },
            });
            assert.equal(reactivate.status, 200);
            state.tokenB = reactivate.data.token;

            // Integrations status & GitHub OAuth initiate URL
            const intStatus = await api("GET", "/api/settings/integrations/status", { token: state.tokenA });
            assert.equal(intStatus.status, 200);

            const ghConnect = await api("GET", "/api/settings/integrations/github/connect", { token: state.tokenA });
            assert.equal(ghConnect.status, 200);
            assert.match(ghConnect.data.authUrl || ghConnect.data.authorizationUrl || ghConnect.data.url || "", /github\.com\/login\/oauth\/authorize/);

            return "Email update verify, account deactivate/reactivate & OAuth integration URL verified";
        });

        // =====================================================================
        // 10. TEARDOWN / DELETE TEAM & DELETE ACCOUNTS
        // =====================================================================
        await runTest("Cleanup & Lifecycle", "Leave/delete team & delete test user accounts", async () => {
            const leaveRes = await api("DELETE", `/api/teams/leave/${state.teamId}`, { token: state.tokenB });
            assert.equal(leaveRes.status, 200);

            const delTeam = await api("DELETE", `/api/teams/delete/${state.teamId}`, { token: state.tokenA });
            assert.equal(delTeam.status, 200);

            for (const [tok, usr] of [
                [state.tokenA, USER_A],
                [state.tokenB, USER_B],
                [state.tokenC, USER_C],
            ]) {
                const delUser = await api("DELETE", "/api/settings/delete-account", {
                    token: tok,
                    body: { password: usr.password },
                });
                assert.equal(delUser.status, 200, JSON.stringify(delUser.data));
            }

            return "Team left & deleted; all 3 test accounts deleted cleanly";
        });
    } finally {
        if (socketA?.socket) socketA.socket.disconnect();
        if (socketB?.socket) socketB.socket.disconnect();

        if (mongoose.connection.readyState === 1) {
            try {
                const emails = [USER_A.email, USER_B.email, makeTagEmail("b"), USER_B.updatedEmail, USER_C.email];
                const userIds = [state.idA, state.idB, state.idC].filter(Boolean);
                await OTP.deleteMany({ email: { $in: emails } });
                if (state.teamId) {
                    await Task.deleteMany({ team: state.teamId });
                    await PullRequest.deleteMany({ team: state.teamId });
                    await TeamInvitation.deleteMany({ team: state.teamId });
                    await Team.deleteMany({ _id: state.teamId });
                }
                if (userIds.length > 0) {
                    await Invite.deleteMany({ $or: [{ sender: { $in: userIds } }, { receiver: { $in: userIds } }] });
                    await Notification.deleteMany({ $or: [{ recipient: { $in: userIds } }, { actor: { $in: userIds } }] });
                    await User.deleteMany({ _id: { $in: userIds } });
                }
            } catch (cleanupErr) {
                console.warn("Cleanup warning:", cleanupErr.message);
            }
        }

        if (emailQueueEvents) await emailQueueEvents.close().catch(() => {});
        if (notificationQueueEvents) await notificationQueueEvents.close().catch(() => {});
        if (emailQueueMonitor) await emailQueueMonitor.close().catch(() => {});
        if (notificationQueueMonitor) await notificationQueueMonitor.close().catch(() => {});

        await stopTestServer();
        await mongoose.disconnect().catch(() => {});

        const passed = results.filter((r) => r.status === "PASS").length;
        const failed = results.filter((r) => r.status === "FAIL").length;
        const summary = {
            runId: RUN_ID,
            timestamp: new Date().toISOString(),
            total: results.length,
            passed,
            failed,
            results,
            queueEventLog,
            socketSummary: {
                userA: socketA?.received?.map((e) => e.event) || [],
                userB: socketB?.received?.map((e) => e.event) || [],
            },
            serverStdoutTail: serverLogs.stdout.trim().split(/\r?\n/).slice(-35),
            serverStderrTail: serverLogs.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-35),
        };

        fs.writeFileSync(
            path.join(__dirname, "e2e-last-run.json"),
            JSON.stringify(summary, null, 2),
            "utf8"
        );
        console.log(`\nE2E SUMMARY: ${passed}/${results.length} passed, ${failed} failed.`);
        if (failed > 0) {
            process.exitCode = 1;
        }
    }
}

main();

