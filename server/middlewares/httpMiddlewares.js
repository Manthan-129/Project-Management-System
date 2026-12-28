const { randomUUID } = require("node:crypto");

const PRODUCTION_CLIENT_ORIGIN = "https://project-management-system-sand.vercel.app";

const getAllowedOrigins = (env = process.env) => {
    const configuredOrigins = [
        env.CLIENT_URL || "",
        ...(env.CORS_ALLOWED_ORIGINS || "").split(","),
    ]
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter(Boolean);

    if (env.NODE_ENV === "production") {
        configuredOrigins.push(PRODUCTION_CLIENT_ORIGIN);
    } else {
        configuredOrigins.push(
            "http://localhost:5173",
            "http://localhost:5174",
            "http://localhost:3000",
            "http://127.0.0.1:5173"
        );
    }

    return [...new Set(configuredOrigins)];
};

const requestIdMiddleware = (req, res, next) => {
    const suppliedId = req.get("x-request-id");
    const requestId =
        typeof suppliedId === "string" && /^[\w.-]{1,128}$/.test(suppliedId)
            ? suppliedId
            : randomUUID();

    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    next();
};

const requestLogger = (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on("finish", () => {
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        const route = req.route?.path;
        const path = route ? `${req.baseUrl}${route}` : "<unmatched>";
        console.log(
            JSON.stringify({
                level: "info",
                event: "http_request",
                requestId: req.requestId,
                method: req.method,
                path,
                statusCode: res.statusCode,
                durationMs: Math.round(durationMs * 100) / 100,
            })
        );
    });
    next();
};

module.exports = {
    getAllowedOrigins,
    requestIdMiddleware,
    requestLogger,
};
