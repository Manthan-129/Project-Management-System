const { createHash } = require("node:crypto");
const Redis = require("ioredis");
const { getQueuePrefix, getRedisConfig, isRedisConfigured } = require("../configs/redis");

const positiveInteger = (name, fallback) => {
    const value = Number.parseInt(process.env[name], 10);
    return Number.isInteger(value) && value > 0 ? value : fallback;
};

const windowMs = positiveInteger("RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000);
const configured = isRedisConfigured();
const redisClient = configured
    ? new Redis({
        ...getRedisConfig(),
        lazyConnect: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        commandTimeout: 3000,
    })
    : null;

if (redisClient) {
    redisClient.on("error", () => {
        console.warn("OTP rate-limit Redis connection warning.");
    });
}

const incrementWithExpiry = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
    redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
return { count, redis.call("PTTL", KEYS[1]) }
`;

const createOtpLimiter = (
    environmentName,
    fallback,
    bucket,
    {
        client = redisClient,
        periodMs = windowMs,
        keyPrefix = getQueuePrefix(),
        message = "Too many OTP requests. Please try again later.",
    } = {}
) => {
    const limit = positiveInteger(environmentName, fallback);

    return async (req, res, next) => {
        if (!client) {
            return res.status(503).json({
                success: false,
                message: "OTP protection is unavailable. Configure Redis and try again.",
            });
        }

        const ipHash = createHash("sha256").update(req.ip || "unknown").digest("hex");
        const key = `${keyPrefix}:otp-rate-limit:${bucket}:${ipHash}`;

        try {
            const [count, ttl] = await client.eval(
                incrementWithExpiry,
                1,
                key,
                periodMs
            );
            const remaining = Math.max(0, limit - Number(count));

            res.set({
                "RateLimit-Limit": String(limit),
                "RateLimit-Remaining": String(remaining),
                "RateLimit-Reset": String(Math.ceil(Number(ttl) / 1000)),
                "RateLimit-Policy": `${limit};w=${Math.ceil(periodMs / 1000)}`,
            });

            if (Number(count) > limit) {
                res.set("Retry-After", String(Math.max(1, Math.ceil(Number(ttl) / 1000))));
                return res.status(429).json({
                    success: false,
                    message,
                });
            }

            return next();
        } catch {
            console.error("OTP rate-limit check failed because Redis is unavailable.");
            return res.status(503).json({
                success: false,
                message: "OTP protection is unavailable. Please try again later.",
            });
        }
    };
};

const closeOtpRateLimiter = async () => {
    if (redisClient) {
        try {
            await redisClient.quit();
        } catch {
            redisClient.disconnect();
        }
    }
};

module.exports = {
    createOtpLimiter,
    otpRequestLimiter: createOtpLimiter("OTP_REQUEST_RATE_LIMIT_MAX", 5, "request"),
    otpVerificationLimiter: createOtpLimiter("OTP_VERIFY_RATE_LIMIT_MAX", 10, "verify"),
    loginRateLimiter: createOtpLimiter("AUTH_RATE_LIMIT_MAX", 20, "login", {
        message: "Too many login attempts. Please try again later.",
    }),
    closeOtpRateLimiter,
};
