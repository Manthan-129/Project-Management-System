require("dotenv").config();

const http = require("http");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const mongoose = require("mongoose");

const { connectDB } = require("./configs/db");
const { connectCloudinary } = require("./configs/cloudinary");
const { isRedisConfigured } = require("./configs/redis");
const { initSocket, closeSocket } = require("./configs/socket");
const { initEmailQueue, closeEmailQueue } = require("./queues/emailQueue");
const { initEmailWorker, closeEmailWorker } = require("./workers/emailWorker");
const { initNotificationQueue, closeNotificationQueue } = require("./queues/notificationQueue");
const { initNotificationWorker, closeNotificationWorker } = require("./workers/notificationWorker");
const {
    closeOtpRateLimiter,
    checkRateLimiterHealth,
    createRedisRateLimiter,
} = require("./middlewares/otpRateLimiters");
const {
    getAllowedOrigins,
    requestIdMiddleware,
    requestLogger,
} = require("./middlewares/httpMiddlewares");

const { authRouter } = require("./routes/AuthRoutes");
const settingsRouter = require("./routes/SettingsRoutes");
const inviteRouter = require("./routes/DashboardRoutes/InviteRoutes");
const teamRouter = require("./routes/DashboardRoutes/TeamRoutes");
const taskRouter = require("./routes/DashboardRoutes/TaskRoutes");
const pullRequestRouter = require("./routes/DashboardRoutes/PullRequestRoutes");
const notificationRouter = require("./routes/DashboardRoutes/NotificationRoutes");

const app = express();
const trustedProxyHops = Number.parseInt(process.env.TRUST_PROXY_HOPS, 10);
app.set(
    "trust proxy",
    Number.isInteger(trustedProxyHops) && trustedProxyHops >= 0 ? trustedProxyHops : 0
);
const PORT = process.env.PORT || 5000;

let server;
let shuttingDown = false;

const getPositiveIntegerEnv = (name, fallback) => {
    const value = Number.parseInt(process.env[name], 10);
    return Number.isInteger(value) && value > 0 ? value : fallback;
};

const RATE_LIMIT_WINDOW_MS = getPositiveIntegerEnv("RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000);

const apiLimiter = createRedisRateLimiter(
    getPositiveIntegerEnv("API_RATE_LIMIT_MAX", 300),
    "api",
    { periodMs: RATE_LIMIT_WINDOW_MS }
);
const authLimiter = createRedisRateLimiter(
    getPositiveIntegerEnv("AUTH_RATE_LIMIT_MAX", 20),
    "auth",
    { periodMs: RATE_LIMIT_WINDOW_MS }
);

async function shutdown(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: "info", event: "shutdown_started" }));

    try {
        await Promise.allSettled([
            closeEmailWorker(),
            closeEmailQueue(),
            closeNotificationWorker(),
            closeNotificationQueue(),
            closeOtpRateLimiter(),
            closeSocket(),
            mongoose.disconnect(),
        ]);
    } finally {
        if (server?.listening) {
            await new Promise((resolve) => server.close(resolve));
        }
        console.log(JSON.stringify({ level: "info", event: "shutdown_complete" }));
        process.exit(exitCode);
    }
}

process.once("SIGINT", () => shutdown(0));
process.once("SIGTERM", () => shutdown(0));
process.once("uncaughtException", (err) => {
    console.error(JSON.stringify({
        level: "fatal",
        event: "uncaught_exception",
        errorName: err?.name || "Error",
        errorCode: err?.code,
    }));
    shutdown(1);
});
process.on("unhandledRejection", () => {
    console.error(JSON.stringify({ level: "error", event: "unhandled_rejection" }));
});

const startServer = async () => {
    try {
        await connectDB();
        connectCloudinary();

        // Initialize BullMQ queues and background workers
        initEmailQueue();
        initEmailWorker();
        initNotificationQueue();
        initNotificationWorker();

        const allowedOrigins = getAllowedOrigins();
        app.use(requestIdMiddleware);
        app.use(requestLogger);
        app.use(helmet({
            crossOriginResourcePolicy: { policy: "cross-origin" },
            contentSecurityPolicy: {
                directives: {
                    defaultSrc: ["'self'"],
                    baseUri: ["'self'"],
                    frameAncestors: ["'none'"],
                    objectSrc: ["'none'"],
                    formAction: ["'self'"],
                    ...(process.env.NODE_ENV === "production"
                        ? { upgradeInsecureRequests: [] }
                        : {}),
                },
            },
        }));

        app.use(
            cors({
                origin(origin, callback) {
                    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
                    const error = new Error("Origin is not allowed");
                    error.status = 403;
                    return callback(error);
                },
                credentials: true,
            })
        );

        app.use(compression());

        app.use(express.json({ limit: "1mb" }));
        app.use(express.urlencoded({ extended: true, limit: "1mb" }));

        // Rate-limit the complete REST API surface. The auth router remains
        // intentionally stricter than the rest of the application. Both limits
        // use Redis so they remain consistent across API instances.
        app.use("/api", apiLimiter);
        app.use("/api/auth", authLimiter);

        app.get("/health", (_req, res) => {
            res.status(200).json({ success: true, status: "ok" });
        });

        app.get("/ready", async (_req, res) => {
            const databaseReady = mongoose.connection.readyState === 1;
            const redisHealth = await checkRateLimiterHealth();
            const redisReady = isRedisConfigured() && redisHealth.status === "connected";
            const ready = databaseReady && redisReady && !shuttingDown;

            res.status(ready ? 200 : 503).json({
                success: ready,
                status: ready ? "ready" : "not_ready",
                dependencies: {
                    database: databaseReady ? "connected" : "unavailable",
                    redis: redisReady ? "connected" : "unavailable",
                },
            });
        });

        app.get("/", (req, res) => {
            res.status(200).json({
                success: true,
                message: "DevDash API is running",
            });
        });

        app.use("/api/auth", authRouter);
        app.use("/api/settings", settingsRouter);
        app.use("/api/invites", inviteRouter);
        app.use("/api/teams", teamRouter);
        app.use("/api/tasks", taskRouter);
        app.use("/api/pull-requests", pullRequestRouter);
        app.use("/api/notifications", notificationRouter);

        app.use((req, res) => {
            res.status(404).json({
                success: false,
                message: "Route not found",
            });
        });

        app.use((err, req, res, next) => {
            if (res.headersSent) {
                return next(err);
            }

            const status = Number.isInteger(err.status) && err.status >= 400 && err.status <= 599
                ? err.status
                : 500;
            if (status >= 500) {
                console.error(JSON.stringify({
                    level: "error",
                    event: "request_failed",
                    requestId: req.requestId,
                    errorName: err.name || "Error",
                    errorCode: err.code,
                }));
            }
            res.status(status).json({
                success: false,
                message: status < 500 ? err.message : "Internal Server Error",
                requestId: req.requestId,
            });
        });

        // Create HTTP server for Express and Socket.io integration
        server = http.createServer(app);

        // Initialize WebSockets with authentication & room handling
        initSocket(server, allowedOrigins);

        server.listen(PORT, () => {
            console.log(JSON.stringify({
                level: "info",
                event: "server_listening",
                port: PORT,
            }));
        });
    } catch (err) {
        console.error(JSON.stringify({
            level: "fatal",
            event: "startup_failed",
            errorName: err?.name || "Error",
            errorCode: err?.code,
        }));
        process.exit(1);
    }
};

startServer();
